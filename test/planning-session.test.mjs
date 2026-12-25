import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";
import { createTask, updateTask, confirmTask } from "../dist/cli/tasks.js";
import { loadProjectState } from "../dist/cli/settings.js";
import { createFixtureLeadPlanner } from "../dist/planning/fixtures.js";
import { createService } from "../dist/backend/service.js";
import { assertBackendSnapshot } from "../dist/backend/contracts.js";

const withState = async (name, body) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `boss-p1-${name}-`));
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const state = await loadProjectState(root, dataDir);
    await body({ state, root, dataDir, dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("two_unrelated_tasks_produce_different_dynamic_proposals", async () => {
  await withState("two-tasks", async ({ state }) => {
    const planner = createFixtureLeadPlanner();
    const download = await createTask(state, "auto", "帮我整理下载文件夹", {
      planner,
      plannerSource: "fixture",
    });
    const convert = await createTask(state, "auto", "为 lib 增加转换函数并独立验收", {
      planner,
      plannerSource: "fixture",
    });
    assert.equal(download.preview.source, "fixture");
    assert.equal(download.preview.questions.length, 1);
    assert.equal(download.preview.questions[0].id, "q_download_action");
    assert.deepEqual(
      download.preview.questions[0].options.map((option) => option.id),
      ["preview", "move"],
    );
    assert.equal(download.preview.questions[0].recommendedOptionId, "preview");
    assert.ok(download.preview.questions[0].recommendationReason.length > 0);
    assert.deepEqual(download.preview.clarifications, [
      download.preview.questions[0].text,
    ]);
    assert.equal(download.preview.candidates.find((c) => c.id === "c_preview").recommended, true);
    assert.equal(download.preview.recommendedCandidateId, "c_preview");
    assert.ok(
      download.blockers.some(
        (issue) => issue.code === "PLAN_QUESTION_UNANSWERED" && issue.path === "q_download_action",
      ),
    );

    assert.equal(convert.preview.questions.length, 2);
    assert.deepEqual(
      convert.preview.questions.map((question) => question.id),
      ["q_scope", "q_interface"],
    );
    // 开放题：无预设选项。
    assert.deepEqual(convert.preview.questions[1].options, []);
    assert.equal(convert.preview.recommendedCandidateId, "c_team");
    assert.notDeepEqual(
      convert.preview.questions.map((question) => question.text),
      download.preview.questions.map((question) => question.text),
    );
    // 问题未回答前确认被阻塞，且不产生任何执行。
    await assert.rejects(() => confirmTask(state, download.graphId, 1), /error|graph/i);
    assert.deepEqual(Object.keys(state.runs), []);
  });
});

test("answers_one_question_keep_other_and_delete_resolved_blocker", async () => {
  await withState("answers", async ({ state, root }) => {
    const planner = createFixtureLeadPlanner();
    const created = await createTask(state, "auto", "为 lib 增加转换函数并独立验收", {
      planner,
      plannerSource: "fixture",
    });
    const graphId = created.graphId;
    const updated = await updateTask(
      state,
      {
        graphId,
        revision: 1,
        answers: [{ questionId: "q_scope", optionId: "basic", text: "先覆盖字符串" }],
      },
      { planner, plannerSource: "fixture" },
    );
    assert.equal(updated.revision, 2);
    assert.equal(updated.state, "draft");
    assert.deepEqual(updated.preview.questions.map((question) => question.id), ["q_interface"]);
    assert.deepEqual(updated.preview.clarifications, [updated.preview.questions[0].text]);
    assert.equal(
      updated.blockers.some(
        (issue) => issue.code === "PLAN_QUESTION_UNANSWERED" && issue.path === "q_scope",
      ),
      false,
    );
    assert.ok(
      updated.blockers.some(
        (issue) => issue.code === "PLAN_QUESTION_UNANSWERED" && issue.path === "q_interface",
      ),
    );
    assert.ok(updated.preview.reasons.some((reason) => reason.includes("回答 q_scope")));
    assert.equal(
      updated.preview.reasons.some((reason) => reason.includes("初始")),
      false,
      "old preview reasons must not be copied into the replanned revision",
    );

    // 过期版本、未知选项、已答问题、冲突重复、空开放题都被拒绝且不改图。
    await assert.rejects(
      () => updateTask(state, { graphId, revision: 1, goal: "过期版本" }, { planner }),
      /revision/i,
    );
    await assert.rejects(
      () =>
        updateTask(
          state,
          { graphId, revision: 2, answers: [{ questionId: "q_interface", optionId: "nope" }] },
          { planner },
        ),
      /unknown option/,
    );
    await assert.rejects(
      () =>
        updateTask(
          state,
          { graphId, revision: 2, answers: [{ questionId: "q_scope", optionId: "basic" }] },
          { planner },
        ),
      /already answered|unknown or stale/,
    );
    await assert.rejects(
      () =>
        updateTask(
          state,
          {
            graphId,
            revision: 2,
            answers: [
              { questionId: "q_interface", text: "A" },
              { questionId: "q_interface", text: "B" },
            ],
          },
          { planner },
        ),
      /conflicting duplicate/,
    );
    await assert.rejects(
      () =>
        updateTask(
          state,
          { graphId, revision: 2, answers: [{ questionId: "q_interface", text: "   " }] },
          { planner },
        ),
      /requires an optionId|non-empty text/,
    );
    assert.equal(state.graphs[graphId].revision, 2);

    const finished = await updateTask(
      state,
      {
        graphId,
        revision: 2,
        answers: [{ questionId: "q_interface", text: "保持现有 CommonJS 导出" }],
      },
      { planner, plannerSource: "fixture" },
    );
    assert.equal(finished.revision, 3);
    assert.deepEqual(finished.preview.questions, []);
    assert.equal(
      finished.blockers.some((issue) => issue.code === "PLAN_QUESTION_UNANSWERED"),
      false,
    );
    const confirmed = await confirmTask(state, graphId, 3);
    assert.equal(confirmed.revision, 3);
    assert.equal(confirmed.hash.length, 64);
    // 规划/确认阶段不启动执行，也不改用户文件。
    assert.deepEqual(Object.keys(state.runs), []);
    assert.equal(await readFile(path.join(root, "readme.md"), "utf8"), "# demo\n");
  });
});

test("zero_question_small_task_confirms_without_questions", async () => {
  await withState("small", async ({ state }) => {
    const planner = createFixtureLeadPlanner();
    const created = await createTask(state, "auto", "只改 README 的标题", {
      planner,
      plannerSource: "fixture",
    });
    assert.deepEqual(created.preview.questions, []);
    assert.deepEqual(created.preview.clarifications, []);
    assert.equal(created.blockers.some((issue) => issue.code === "PLAN_QUESTION_UNANSWERED"), false);
    const confirmed = await confirmTask(state, created.graphId, 1);
    assert.equal(confirmed.revision, 1);
  });
});

test("lead_invalid_proposal_keeps_editable_draft_and_failed_replan_is_atomic", async () => {
  await withState("invalid-plan", async ({ state }) => {
    const invalid = await createTask(state, "auto", "目标", {
      planner: async () => "这不是 JSON，只是终端文字",
      plannerSource: "fixture",
    });
    assert.equal(invalid.preview.source, "fallback");
    assert.match(invalid.preview.leadError, /JSON|proposal/i);
    assert.equal(invalid.preview.leadErrorKind, "no_proposal");
    assert.deepEqual(invalid.preview.questions, []);
    assert.equal(invalid.state, "draft");
    // 仍可继续显式编辑/确认草稿。
    const edited = await updateTask(state, {
      graphId: invalid.graphId,
      revision: 1,
      goal: "目标（用户手动修订）",
    });
    assert.equal(edited.revision, 2);

    // 初次给问题，修订时 Lead 返回非法提案：原子失败，旧草稿/问题保持不变。
    let calls = 0;
    const planner = async (request) => {
      calls += 1;
      if (request.phase === "initial") {
        return {
          questions: [
            {
              id: "q1",
              text: "选择方案",
              options: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
            },
          ],
        };
      }
      return "{ broken json";
    };
    const created = await createTask(state, "auto", "需要规划的任务", {
      planner,
      plannerSource: "fixture",
    });
    const before = JSON.parse(JSON.stringify(state.graphs[created.graphId]));
    await assert.rejects(
      () =>
        updateTask(
          state,
          { graphId: created.graphId, revision: 1, answers: [{ questionId: "q1", optionId: "a" }] },
          { planner, plannerSource: "fixture" },
        ),
      /Lead replanning failed/,
    );
    assert.deepEqual(state.graphs[created.graphId], before);
    assert.equal(state.graphs[created.graphId].revision, 1);
    assert.equal(state.graphs[created.graphId].preview.questions.length, 1);
    assert.equal(calls, 2);
  });
});

test("lead_error_kind_distinguishes_missing_shape_rejected_and_runtime_failures", async () => {
  await withState("lead-error-kinds", async ({ state }) => {
    const noProposal = await createTask(state, "auto", "无输出", {
      planner: async () => "plain text only",
      plannerSource: "fixture",
    });
    assert.equal(noProposal.preview.source, "fallback");
    assert.equal(noProposal.preview.leadErrorKind, "no_proposal");

    const invalidShape = await createTask(state, "auto", "形状错误", {
      planner: async () =>
        JSON.stringify({
          questions: [],
          candidates: [
            { id: "c1", label: "A" },
            { id: "c1", label: "B" },
          ],
        }),
      plannerSource: "fixture",
    });
    assert.equal(invalidShape.preview.source, "fallback");
    assert.equal(invalidShape.preview.leadErrorKind, "invalid_proposal");
    assert.match(invalidShape.preview.leadError, /duplicate candidate id/i);

    const rejected = await createTask(state, "single-edit", "校验拒绝", {
      planner: async () =>
        JSON.stringify({
          questions: [],
          nodes: [
            {
              id: "n1",
              role: "lead",
              readScopes: ["."],
              writeScopes: ["."],
            },
          ],
        }),
      plannerSource: "fixture",
    });
    assert.equal(rejected.preview.source, "fallback");
    assert.equal(rejected.preview.leadErrorKind, "validation_failed");
    assert.match(rejected.preview.leadError, /validation/i);

    const crashed = await createTask(state, "auto", "运行异常", {
      planner: async () => {
        throw new Error("port failed before any model output");
      },
      plannerSource: "fixture",
    });
    assert.equal(crashed.preview.source, "fallback");
    assert.equal(crashed.preview.leadErrorKind, "planning_failed");
  });
});

test("service_snapshot_and_receipt_keep_lead_error_kind", async () => {
  await withState("lead-error-snapshot", async ({ root, dataDir }) => {
    const service = createService({
      root,
      dataDir,
      planner: async () => "plain text only",
    });
    const projectId = (await service.snapshot()).projectId;
    const created = await service.submit({
      commandId: "err_kind_create",
      type: "task.create",
      projectId,
      payload: { template: "auto", goal: "无结构化提案" },
    });
    assert.equal(created.status, "completed", created.detail ?? "");
    assert.equal(created.result.task.preview.source, "fallback");
    assert.equal(created.result.task.preview.leadErrorKind, "no_proposal");
    assert.match(created.result.task.preview.leadError, /JSON/i);
    const snapshot = assertBackendSnapshot(
      await service.snapshot({ graphId: created.result.task.graphId }),
    );
    assert.equal(snapshot.graph.preview.source, "fallback");
    assert.equal(snapshot.graph.preview.leadErrorKind, "no_proposal");
  });
});

test("replan_permission_expansion_requires_reconfirmation", async () => {
  await withState("perm-expand", async ({ state }) => {
    const baseNode = {
      id: "edit",
      title: "修改范围",
      role: "lead",
      instruction: "按确认范围修改",
      inputs: [],
      outputs: ["diff"],
      requiredCapabilities: ["conversation.read", "workspace.write", "artifact.report"],
      workspacePolicy: "files",
      permissionProfile: "workspace-write",
      acceptance: ["完成修改"],
      readScopes: ["."],
      writeScopes: ["src/"],
      approvalOperations: [],
      allowFileApproval: true,
      tempDir: "tmp/edit",
    };
    const planner = async (request) => {
      if (request.phase === "initial") {
        return {
          template: "single-edit",
          questions: [
            {
              id: "q_scope",
              text: "权限范围？",
              options: [
                { id: "basic", label: "只改 src" },
                { id: "wide", label: "还允许 lib" },
              ],
              recommendedOptionId: "basic",
            },
          ],
          delegation: { mode: "lead-only" },
          nodes: [baseNode],
          reasons: ["初始规划"],
          requiresConfirmation: true,
        };
      }
      return {
        template: "single-edit",
        questions: [],
        delegation: { mode: "lead-only" },
        nodes: [{ ...baseNode, writeScopes: ["src/", "lib/"], acceptance: ["完成修改", "lib 同步更新"] }],
        reasons: ["按用户选择扩大写入范围到 lib/"],
        requiresConfirmation: true,
      };
    };
    const created = await createTask(state, "auto", "修改代码并允许按需扩展范围", {
      planner,
      plannerSource: "fixture",
    });
    assert.deepEqual(state.graphs[created.graphId].nodes[0].writeScopes, ["src/"]);
    const updated = await updateTask(
      state,
      { graphId: created.graphId, revision: 1, answers: [{ questionId: "q_scope", optionId: "wide" }] },
      { planner, plannerSource: "fixture" },
    );
    assert.equal(updated.revision, 2);
    assert.deepEqual(updated.preview.questions, []);
    assert.deepEqual(state.graphs[created.graphId].nodes[0].writeScopes, ["src/", "lib/"]);
    assert.ok(updated.preview.reasons.some((reason) => reason.includes("权限范围变化")));
    assert.equal(updated.preview.requiresConfirmation, true);
  });
});

test("service_task_planning_returns_valid_contract_snapshots_and_receipts", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-p1-service-"));
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const service = createService({
      root,
      dataDir,
      planner: createFixtureLeadPlanner(),
    });
    const projectId = (await service.snapshot()).projectId;
    const created = await service.submit({
      commandId: "p1_create",
      type: "task.create",
      projectId,
      payload: { template: "auto", goal: "帮我整理下载文件夹" },
    });
    assert.equal(created.status, "completed", created.detail ?? "");
    assert.equal(created.result.task.preview.questions.length, 1);
    assert.equal(created.result.task.preview.questions[0].recommendedOptionId, "preview");
    assert.equal(created.result.task.preview.source, "fixture");
    const graphId = created.result.task.graphId;
    const snapshot = assertBackendSnapshot(await service.snapshot({ graphId }));
    assert.equal(snapshot.graph.preview.questions.length, 1);
    assert.equal(snapshot.graph.preview.questions[0].options.length, 2);

    const bad = await service.submit({
      commandId: "p1_bad_answer",
      type: "task.update",
      projectId,
      payload: {
        graphId,
        revision: 1,
        answers: [{ questionId: "q_download_action", optionId: "missing" }],
      },
    });
    assert.equal(bad.status, "failed");
    assert.equal(bad.code, "ERR_PLAN_ANSWER_UNKNOWN_OPTION");
    assert.match(bad.detail, /unknown option/);

    const answered = await service.submit({
      commandId: "p1_answer",
      type: "task.update",
      projectId,
      payload: {
        graphId,
        revision: 1,
        answers: [{ questionId: "q_download_action", optionId: "preview" }],
      },
    });
    assert.equal(answered.status, "completed", answered.detail ?? "");
    assert.equal(answered.result.task.revision, 2);
    assert.deepEqual(answered.result.task.preview.questions, []);
    assert.equal(answered.result.task.preview.recommendedCandidateId, "c_preview");

    const staleNow = await service.submit({
      commandId: "p1_stale_2",
      type: "task.update",
      projectId,
      payload: { graphId, revision: 1, goal: "又改" },
    });
    assert.equal(staleNow.status, "failed");
    assert.match(staleNow.detail, /revision/i);
    const disk = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));
    assert.deepEqual(Object.keys(disk.runs), []);
    assert.equal(await readFile(path.join(root, "readme.md"), "utf8"), "# demo\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
