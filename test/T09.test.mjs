import assert from "node:assert/strict";
import test from "node:test";

import { confirm, draftPlan, validateGraph } from "../dist/planning/graph.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const facts = {
  selectedRoot: "C:/work",
  authorizedRoots: ["C:/work"],
  git: null,
  gitState: "missing",
};
const preferences = { filePolicy: "auto" };
const clone = (value) => JSON.parse(JSON.stringify(value));

test("lead_refuses_dag", () => {
  const base = draftPlan(
    { text: "给项目增加 CSV 导出", template: "change-and-verify" },
    facts,
    preferences,
  ).graph;

  const cyclic = clone(base);
  cyclic.edges.push({
    from: "verify",
    to: "implement",
    kind: "depends_on",
  });
  const cyclicIssues = validateGraph(cyclic);
  const cyclicGraphAccepted = !cyclicIssues.some(
    (issue) => issue.code === "CYCLE" && issue.severity === "error",
  );
  assert.equal(cyclicGraphAccepted, false);
  assert.ok(cyclicIssues.some((issue) => issue.code === "CYCLE"));

  const missing = clone(base);
  missing.nodes.find((node) => node.id === "verify").inputs[0] =
    "spec.notes.md";
  const missingIssues = validateGraph(missing);
  const missingArtifactAccepted = !missingIssues.some(
    (issue) => issue.code === "MISSING_ARTIFACT" && issue.severity === "error",
  );
  assert.equal(missingArtifactAccepted, false);
  assert.equal(
    missingIssues.find((issue) => issue.code === "MISSING_ARTIFACT")?.nodeId,
    "verify",
  );

  const typo = draftPlan(
    { text: "修正一个错字", template: "single-edit" },
    facts,
    preferences,
  );
  const typoNodeCount = typo.graph.nodes.length;
  assert.equal(typoNodeCount, 1);
  assert.equal(typo.graph.nodes[0].role, "lead");
  assert.ok(typo.graph.nodes[0].permissionProfile.length > 0);
  assert.ok(typo.graph.nodes[0].acceptance.length > 0);
  const confirmed = confirm(typo.graph, 1);
  assert.equal(confirmed.revision, 1);
  assert.equal(confirmed.hash.length, 64);

  // Lead 声称独做不能抹掉必需的实现与独立复核岗位。
  const refused = draftPlan(
    {
      text: "实现功能并由独立成员复核",
      template: "change-and-verify",
      leadClaimsSolo: true,
      requireIndependentReview: true,
    },
    facts,
    preferences,
  );
  const requiredWorkers = refused.graph.delegation.workerNodes
    .map((nodeId) => refused.graph.nodes.find((node) => node.id === nodeId))
    .filter(Boolean);
  assert.ok(requiredWorkers.length >= 2);
  assert.ok(
    refused.issues.some((issue) => issue.code === "LEAD_SOLO_CONFLICT"),
  );
  assert.throws(() => confirm(refused.graph, 1), /error|独立|graph/i);

  // “整理下载”不能由 Lead 自行解释为移动文件。
  const ambiguous = draftPlan(
    { text: "帮我自动整理下载文件" },
    facts,
    preferences,
  );
  assert.ok(
    ambiguous.issues.some((issue) => issue.code === "NEEDS_USER_DECISION"),
  );
  assert.equal(ambiguous.preview.clarifications.length, 1);
  assert.throws(() => confirm(ambiguous.graph, 1));

  // 三条样例预览都能生成可编辑图。
  const literature = draftPlan(
    { text: "收集论文并按主题整理综述", template: "literature" },
    facts,
    preferences,
  );
  assert.equal(literature.graph.nodes.length, 4);
  assert.ok(literature.preview.nodeCount >= 4);

  const actual = {
    cyclicGraphAccepted,
    missingArtifactAccepted,
    typoNodeCount,
  };
  assert.deepEqual(actual, {
    cyclicGraphAccepted: false,
    missingArtifactAccepted: false,
    typoNodeCount: 1,
  });
  console.log(
    resultLine(
      "lead_refuses_dag",
      {
        cyclicGraphAccepted: false,
        missingArtifactAccepted: false,
        typoNodeCount: 1,
      },
      actual,
      {
        requiredWorkers: requiredWorkers.map((node) => node.id),
        clarifications: ambiguous.preview.clarifications,
        templates: {
          typo: typo.graph.nodes.map((node) => node.id),
          literature: literature.graph.nodes.map((node) => node.id),
          csv: base.nodes.map((node) => node.id),
        },
      },
    ),
  );
});

test("scope_fields_frozen", () => {
  const base = draftPlan(
    { text: "给项目增加 CSV 导出", template: "change-and-verify" },
    facts,
    preferences,
  ).graph;
  const byId = new Map(base.nodes.map((node) => [node.id, node]));
  const implement = byId.get("implement");
  const cases = byId.get("cases");
  const verify = byId.get("verify");
  assert.ok(implement && cases && verify);

  const everyNodeScoped = base.nodes.every(
    (node) =>
      Array.isArray(node.readScopes) &&
      node.readScopes.length > 0 &&
      Array.isArray(node.writeScopes) &&
      Array.isArray(node.approvalOperations) &&
      typeof node.tempDir === "string" &&
      node.tempDir.startsWith("tmp/"),
  );
  assert.equal(everyNodeScoped, true);

  const unsafe = clone(base);
  unsafe.nodes.find((node) => node.id === "implement").writeScopes = [
    "../outside/",
  ];
  const unsafeScopeRejected = validateGraph(unsafe).some(
    (issue) => issue.code === "MALFORMED_SCOPE",
  );
  assert.equal(unsafeScopeRejected, true);

  const unscoped = clone(base);
  unscoped.nodes.find((node) => node.id === "implement").writeScopes = [];
  const unscopedWriteRejected = validateGraph(unscoped).some(
    (issue) => issue.code === "UNSCOPED_WRITE",
  );
  assert.equal(unscopedWriteRejected, true);

  const noApproval = clone(base);
  noApproval.nodes.find((node) => node.id === "cases").approvalOperations = [];
  const missingApprovalRejected = validateGraph(noApproval).some(
    (issue) => issue.code === "MISSING_APPROVAL_OPERATIONS",
  );
  assert.equal(missingApprovalRejected, true);

  const duplicateTemp = clone(base);
  duplicateTemp.nodes.find((node) => node.id === "cases").tempDir =
    implement.tempDir;
  const duplicateTempRejected = validateGraph(duplicateTemp).some(
    (issue) => issue.code === "DUPLICATE_TEMP_DIR",
  );
  assert.equal(duplicateTempRejected, true);

  const confirmed = confirm(base, 1);
  const changed = clone(base);
  changed.nodes.find((node) => node.id === "implement").writeScopes = [
    "src/other/",
  ];
  const changedConfirmed = confirm(changed, 1);
  const hashCoversScope = confirmed.hash !== changedConfirmed.hash;
  assert.equal(hashCoversScope, true);

  const actual = {
    everyNodeScoped,
    unsafeScopeRejected,
    unscopedWriteRejected,
    missingApprovalRejected,
    duplicateTempRejected,
    hashCoversScope,
  };
  assert.deepEqual(actual, {
    everyNodeScoped: true,
    unsafeScopeRejected: true,
    unscopedWriteRejected: true,
    missingApprovalRejected: true,
    duplicateTempRejected: true,
    hashCoversScope: true,
  });
  console.log(
    resultLine("scope_fields_frozen", actual, actual, {
      scopes: base.nodes.map((node) => ({
        id: node.id,
        readScopes: node.readScopes,
        writeScopes: node.writeScopes,
        approvalOperations: node.approvalOperations,
        tempDir: node.tempDir,
      })),
      hashes: [confirmed.hash, changedConfirmed.hash],
    }),
  );
});
