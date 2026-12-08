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
