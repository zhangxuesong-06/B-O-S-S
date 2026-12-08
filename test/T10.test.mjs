import assert from "node:assert/strict";
import test from "node:test";

import { draftPlan } from "../dist/planning/graph.js";
import {
  claimReady,
  isRoundComplete,
  recordDispatch,
  registerRun,
  resetScheduler,
  runSummary,
} from "../dist/scheduler/claim.js";
import { chooseLead } from "../dist/scheduler/lead.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const CAPABILITIES = [
  "conversation.read",
  "conversation.send",
  "conversation.reply",
  "permission.native",
  "cancel",
  "resume",
  "workspace.read",
  "workspace.write",
  "artifact.report",
];

const capabilitySet = (configId) => ({
  configId,
  capabilities: Object.fromEntries(
    CAPABILITIES.map((name) => [
      name,
      {
        state: "verified",
        source: "live",
        version: "test",
        profile: "default",
        checkedAt: "2026-12-03T00:00:00Z",
      },
    ]),
  ),
});

const pool = [
  {
    configId: "cfg_A",
    product: "Codex",
    capacity: 2,
    capabilities: capabilitySet("cfg_A"),
  },
  {
    configId: "cfg_B",
    product: "OpenCode",
    capacity: 2,
    capabilities: capabilitySet("cfg_B"),
  },
];

const facts = {
  selectedRoot: "C:/work",
  authorizedRoots: ["C:/work"],
  git: null,
  gitState: "missing",
};
const preferences = { filePolicy: "auto" };

const configFor = (configId, roles = ["lead"]) => ({
  configId,
  product: "fixture",
  roles,
  capacity: 2,
  active: 0,
  capabilities: capabilitySet(configId),
});

test("one_claim_per_attempt", () => {
  resetScheduler();

  // 自动 Lead 两轮沿用同一位；固定 Lead 缺席不自动换人。
  const autoOne = chooseLead(pool, { mode: "auto" }, {});
  const autoTwo = chooseLead(pool, { mode: "auto" }, {});
  assert.equal(autoOne.configId, autoTwo.configId);
  const fixed = chooseLead(
    pool,
    { mode: "fixed", configId: "cfg_missing" },
    {},
  );
  const fixedLeadReplaced =
    fixed.configId !== null && fixed.configId !== "cfg_missing";
  assert.equal(fixedLeadReplaced, false);
  assert.equal(fixed.replaced, false);
  assert.ok(fixed.blockedReason);

  // 同一节点两次领取只产生一个新尝试。
  const typo = draftPlan(
    { text: "修正一个错字", template: "single-edit" },
    facts,
    preferences,
  ).graph;
  registerRun("run_claim", typo, [configFor("cfg_A")]);
  const first = claimReady("run_claim");
  const second = claimReady("run_claim");
  const claimedAttempts = first.length + second.length;
  assert.equal(first.length, 1);
  assert.equal(second.length, 0);
  assert.equal(claimedAttempts, 1);
  assert.equal(runSummary("run_claim").attempts, 1);
  recordDispatch(first[0], {
    status: "done",
    artifacts: ["diff"],
    evidence: ["edit.diff"],
  });
  assert.equal(isRoundComplete("run_claim"), true);

  // 两项必需交付中一项是空交付，整轮不能完成。
  const emptyGraph = JSON.parse(JSON.stringify(typo));
  emptyGraph.graphId = "tg_empty";
  emptyGraph.nodes = [
    {
      ...typo.nodes[0],
      id: "n1",
      inputs: [],
      outputs: ["a"],
      acceptance: ["n1 完成"],
    },
    {
      ...typo.nodes[0],
      id: "n2",
      inputs: [],
      outputs: ["b"],
      acceptance: ["n2 完成"],
    },
  ];
  emptyGraph.edges = [];
  emptyGraph.finalAcceptance = {
    mode: "user",
    requiredEvidence: ["n1.a", "n2.b"],
  };
  emptyGraph.delegation = {
    mode: "lead-only",
    minimumWorkers: 0,
    workerNodes: [],
    distinctOwners: [],
  };
  registerRun("run_empty", emptyGraph, [configFor("cfg_A")]);
  const emptyAssignments = claimReady("run_empty");
  assert.equal(emptyAssignments.length, 2);
  recordDispatch(emptyAssignments[0], { status: "done", artifacts: [] });
  recordDispatch(emptyAssignments[1], { status: "done", artifacts: ["b"] });
  const emptyDeliveryAccepted = isRoundComplete("run_empty");
  assert.equal(emptyDeliveryAccepted, false);

  const actual = {
    claimedAttempts,
    fixedLeadReplaced,
    emptyDeliveryAccepted,
  };
  assert.deepEqual(actual, {
    claimedAttempts: 1,
    fixedLeadReplaced: false,
    emptyDeliveryAccepted: false,
  });
  console.log(
    resultLine(
      "one_claim_per_attempt",
      {
        claimedAttempts: 1,
        fixedLeadReplaced: false,
        emptyDeliveryAccepted: false,
      },
      actual,
      {
        autoLead: [autoOne.configId, autoTwo.configId],
        fixedBlocked: fixed.blockedReason,
        emptyRun: runSummary("run_empty"),
      },
    ),
  );
});

test("assignment_scopes", () => {
  resetScheduler();
  const graph = draftPlan(
    { text: "给项目增加 CSV 导出", template: "change-and-verify" },
    facts,
    preferences,
  ).graph;
  registerRun("run_scope", graph, [configFor("cfg_scope", ["*"])]);

  const spec = claimReady("run_scope").find(
    (assignment) => assignment.nodeId === "spec",
  );
  assert.ok(spec);
  recordDispatch(spec, { status: "done", artifacts: ["format.md"] });

  const parallel = claimReady("run_scope");
  const implement = parallel.find(
    (assignment) => assignment.nodeId === "implement",
  );
  const cases = parallel.find(
    (assignment) => assignment.nodeId === "cases",
  );
  assert.ok(implement && cases);
  assert.deepEqual(implement.writeScopes, ["src/export/"]);
  assert.deepEqual(implement.readScopes, ["src/", "tests/"]);
  assert.deepEqual(implement.approvalOperations, []);
  assert.equal(implement.tempDir, "tmp/implement");
  assert.deepEqual(cases.approvalOperations, [
    "node --check test/csv.test.cjs",
  ]);
  assert.deepEqual(cases.writeScopes, ["tests/"]);

  recordDispatch(implement, { status: "done", artifacts: ["patch"] });
  recordDispatch(cases, {
    status: "done",
    artifacts: ["test-patch", "syntax-check.json"],
  });

  const verify = claimReady("run_scope").find(
    (assignment) => assignment.nodeId === "verify",
  );
  assert.ok(verify);
  assert.deepEqual(verify.writeScopes, []);
  assert.deepEqual(verify.approvalOperations, ["node --test"]);
  assert.equal(verify.tempDir, "tmp/verify");

  const assignments = [spec, implement, cases, verify];
  const tempDirs = assignments.map((assignment) => assignment.tempDir);
  const uniqueTempDirs = new Set(tempDirs).size;
  const actual = {
    implementWriteScope: implement.writeScopes,
    casesApprovalOperations: cases.approvalOperations,
    verifyReadOnly: verify.writeScopes.length === 0,
    uniqueTempDirs,
  };
  assert.deepEqual(actual, {
    implementWriteScope: ["src/export/"],
    casesApprovalOperations: ["node --check test/csv.test.cjs"],
    verifyReadOnly: true,
    uniqueTempDirs: 4,
  });
  console.log(
    resultLine("assignment_scopes", actual, actual, {
      assignments: assignments.map((assignment) => ({
        nodeId: assignment.nodeId,
        readScopes: assignment.readScopes,
        writeScopes: assignment.writeScopes,
        approvalOperations: assignment.approvalOperations,
        tempDir: assignment.tempDir,
      })),
    }),
  );
});
