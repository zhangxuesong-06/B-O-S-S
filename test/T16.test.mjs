import assert from "node:assert/strict";
import test from "node:test";

import { beginFollowup, resolveInputs } from "../dist/runs/followup.js";
import { registerLineage, resetLineage } from "../dist/runs/lineage.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

test("followup_needs_pending_csv", () => {
  resetLineage();
  registerLineage({
    runId: "runA",
    conversationId: "conv_1",
    parentRunId: null,
    dependencies: [],
    artifacts: [
      {
        id: "csv",
        label: "CSV",
        runId: "runA",
        applied: false,
        accepted: true,
      },
    ],
  });
  registerLineage({
    runId: "runB",
    conversationId: "conv_1",
    parentRunId: "runA",
    dependencies: ["runA"],
    artifacts: [
      {
        id: "tsv",
        label: "TSV",
        runId: "runB",
        applied: false,
        accepted: false,
      },
    ],
  });

  const draft = beginFollowup("runA", {
    kind: "new-deliverable",
    text: "再支持 TSV",
  });
  assert.equal(draft.requiresWriteAuthorization, true);
  assert.deepEqual(draft.dependencies, ["CSV"]);
  assert.equal(draft.reuseSession, true);

  const tsvOnly = resolveInputs([{ runId: "runB" }]);
  assert.equal(tsvOnly.runs, 2);
  assert.deepEqual(tsvOnly.dependsOn, ["CSV"]);
  assert.equal(tsvOnly.canApply, false);
  assert.equal(tsvOnly.tsvOnlyCanApply, false);
  assert.equal(tsvOnly.duplicateInputs, 0);

  const both = resolveInputs([{ runId: "runA" }, { runId: "runB" }]);
  assert.equal(both.runs, 2);
  assert.equal(both.canApply, true);
  assert.equal(both.duplicateInputs, 0);

  const smallChange = beginFollowup("runA", {
    kind: "small-change",
    text: "只改默认文件名",
  });
  assert.equal(smallChange.leadSolo, true);
  assert.deepEqual(smallChange.dependencies, []);

  const actual = {
    runs: tsvOnly.runs,
    dependsOn: tsvOnly.dependsOn,
    tsvOnlyCanApply: tsvOnly.tsvOnlyCanApply,
    duplicateInputs: tsvOnly.duplicateInputs,
  };
  assert.deepEqual(actual, {
    runs: 2,
    dependsOn: ["CSV"],
    tsvOnlyCanApply: false,
    duplicateInputs: 0,
  });
  console.log(
    resultLine(
      "followup_needs_pending_csv",
      {
        runs: 2,
        dependsOn: ["CSV"],
        tsvOnlyCanApply: false,
        duplicateInputs: 0,
      },
      actual,
      {
        draft,
        both,
        smallChange,
      },
    ),
  );
});

test("denied_seed_never_enters_followup", async () => {
  const { registerLineage: register, resetLineage } = await import("../dist/runs/lineage.js");
  const { beginFollowup: begin, resolveInputs: resolve } = await import("../dist/runs/followup.js");
  resetLineage();
  register({
    runId: "runDenied",
    conversationId: "conv_denied",
    parentRunId: null,
    dependencies: [],
    artifacts: [
      {
        id: "denied-file",
        label: "被拒绝的改动",
        runId: "runDenied",
        applied: false,
        accepted: true,
        denied: true,
      },
    ],
  });
  register({
    runId: "runChild",
    conversationId: "conv_denied",
    parentRunId: "runDenied",
    dependencies: ["runDenied"],
    artifacts: [],
  });
  const draft = begin("runDenied", { kind: "new-deliverable", text: "继续" });
  assert.deepEqual(draft.dependencies, []);
  assert.equal(draft.requiresWriteAuthorization, false);
  const resolved = resolve([{ runId: "runChild" }]);
  assert.deepEqual(resolved.dependsOn, []);
  assert.equal(resolved.canApply, true);

  // 真实状态：被拒绝交付的 baseFrom 不能作为后续种子启动运行。
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import("node:fs/promises");
  const pathMod = (await import("node:path")).default;
  const { testTmpRoot } = await import("./tmp-root.mjs");
  const { loadProjectState } = await import("../dist/cli/settings.js");
  const { createTask, confirmTask, runTask } = await import("../dist/cli/tasks.js");
  const dir = await mkdtemp(pathMod.join(testTmpRoot(), "boss-b8-denied-seed-"));
  try {
    const root = pathMod.join(dir, "project");
    const dataDir = pathMod.join(dir, "data");
    await mkdir(root, { recursive: true });
    await writeFile(pathMod.join(root, "readme.md"), "old\n", "utf8");
    const state = await loadProjectState(root, dataDir);
    const task = await createTask(state, "single-edit", "改文档");
    await confirmTask(state, task.graphId, 1);
    const previewFile = pathMod.join(dir, "preview.json");
    await writeFile(
      previewFile,
      JSON.stringify({
        root,
        workspace: pathMod.join(dir, "work"),
        items: [
          {
            relativePath: "readme.md",
            targetPath: pathMod.join(root, "readme.md"),
            mode: "replace",
            beforeSha256: "old",
            afterSha256: "new",
            status: "ready",
          },
        ],
        deletions: [],
        skippedHostFiles: [],
      }),
      "utf8",
    );
    state.runs.run_denied = {
      runId: "run_denied",
      graphId: task.graphId,
      revision: 1,
      status: "completed",
      pendingRequests: [],
      createdAt: new Date().toISOString(),
      fenceEvidence: ["fence:test"],
      delivery: {
        previewPath: previewFile,
        pending: 1,
        deletions: 0,
        status: "denied",
      },
    };
    await assert.rejects(
      () => runTask(state, task.graphId, { baseFrom: "run_denied" }),
      /denied/,
    );
    // 状态没被这个失败消费出第二个运行。
    assert.deepEqual(Object.keys(state.runs), ["run_denied"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
