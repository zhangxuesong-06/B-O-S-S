import assert from "node:assert/strict";
import test from "node:test";

import { handoffLead } from "../dist/runs/handoff.js";
import { reconcileRun } from "../dist/runs/reconcile.js";
import {
  activateRevision,
  getRun,
  isPermissionAuthorized,
  proposeRevision,
  registerPermission,
  registerRun,
  resetRuns,
} from "../dist/runs/revision.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const node = (id) => ({
  id,
  title: id,
  role: "implementation",
  instruction: "",
  inputs: [],
  outputs: [`${id}.out`],
  requiredCapabilities: [],
  workspacePolicy: "files",
  permissionProfile: "workspace-write",
  acceptance: ["初版验收"],
  owner: null,
});

const graph = {
  graphId: "tg_t15",
  revision: 1,
  objective: "修订一个节点",
  workspace: { root: "C:/work", mode: "files" },
  constraints: {},
  routing: { mode: "auto", pool: "approved" },
  delegation: {
    mode: "lead-only",
    minimumWorkers: 0,
    workerNodes: [],
    distinctOwners: [],
  },
  nodes: [node("A"), node("B")],
  edges: [],
  finalAcceptance: { mode: "user", requiredEvidence: [] },
  state: "confirmed",
  hash: "hash",
};

test("late_permission_is_stale", () => {
  resetRuns();
  registerRun(
    "run1",
    graph,
    {
      configId: "lead_old",
      mode: "fixed",
      online: false,
      candidates: ["lead_old", "lead_new"],
    },
    ["A", "B"],
  );
  const refA = {
    projectId: "proj",
    runId: "run1",
    revision: 1,
    nodeId: "A",
    attemptId: "att_run1_A_1",
    sessionId: "member_A",
    kind: "permit",
    connectionEpoch: 1,
    nativeId: "7",
  };
  registerPermission("run1", refA, "att_run1_A_1");

  // 固定 Lead 离线：不自动换人，原请求仍绑定成员会话。
  const fixedHandoff = handoffLead("run1");
  const fixedLeadAutoReplaced = fixedHandoff.replaced;
  assert.equal(fixedLeadAutoReplaced, false);
  assert.equal(fixedHandoff.successor, null);
  assert.equal(fixedHandoff.pendingRequests[0].ref.sessionId, "member_A");

  // 切到自动模式后可从本轮获准集合接任。
  const run = getRun("run1");
  run.lead.mode = "auto";
  run.lead.online = false;
  const autoHandoff = handoffLead("run1");
  assert.equal(autoHandoff.replaced, true);
  assert.equal(autoHandoff.successor, "lead_new");

  // 旧 Lead 不能再提案；新 Lead 可以。
  assert.throws(
    () =>
      proposeRevision(
        "run1",
        { nodeIds: ["A"], reason: "旧 Lead 提案" },
        "lead_old",
      ),
    (error) => error.code === "ERR_NOT_LEAD",
  );
  const proposal = proposeRevision(
    "run1",
    {
      nodeIds: ["A"],
      acceptance: { A: ["新验收条件"] },
      reason: "用户改 A 的验收",
    },
    "lead_new",
  );
  assert.equal(proposal.toRevision, 2);
  const activation = activateRevision("run1", 1);
  assert.equal(activation.revision, 2);
  assert.equal(activation.stalePermissions, 1);

  const approvalInheritedByNewAttempt = isPermissionAuthorized("run1", refA);
  assert.equal(approvalInheritedByNewAttempt, false);
  const reconciliation = reconcileRun("run1");
  const unaffectedB = reconciliation.nodes.B;
  assert.equal(unaffectedB, "running");
  assert.equal(reconciliation.stale.length, 1);

  const actual = {
    approvalInheritedByNewAttempt,
    unaffectedB,
    fixedLeadAutoReplaced,
  };
  assert.deepEqual(actual, {
    approvalInheritedByNewAttempt: false,
    unaffectedB: "running",
    fixedLeadAutoReplaced: false,
  });
  console.log(
    resultLine(
      "late_permission_is_stale",
      {
        approvalInheritedByNewAttempt: false,
        unaffectedB: "running",
        fixedLeadAutoReplaced: false,
      },
      actual,
      {
        proposal,
        activation,
        autoHandoff,
        stalePermissions: reconciliation.stale.length,
      },
    ),
  );
});

test("late_decision_after_revision_is_rejected", () => {
  resetRuns();
  registerRun(
    "run_rev",
    graph,
    { configId: "lead", mode: "fixed", online: true, candidates: ["lead"] },
    ["A", "B"],
  );
  const refA = {
    projectId: "proj",
    runId: "run_rev",
    revision: 1,
    nodeId: "A",
    attemptId: "att_run_rev_A_1",
    sessionId: "member_A",
    kind: "permit",
    connectionEpoch: 1,
    nativeId: "9",
  };
  registerPermission("run_rev", refA, "att_run_rev_A_1");
  proposeRevision("run_rev", { nodeIds: ["A"], reason: "运行中修正" }, "lead");
  activateRevision("run_rev", 1);
  // 旧 revision 的决定现在必须被拒绝，且不能再次用旧版本激活。
  assert.equal(isPermissionAuthorized("run_rev", refA), false);
  assert.throws(
    () => activateRevision("run_rev", 1, { nodeIds: ["A"], reason: "迟到" }),
    (error) => error.code === "ERR_REVISION_MISMATCH",
  );
});

test("revision_state_round_trips_and_rejects_invalid_snapshots_atomically", async () => {
  const revisions = await import("../dist/runs/revision.js");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const pathMod = (await import("node:path")).default;
  const { testTmpRoot } = await import("./tmp-root.mjs");
  const dir = await mkdtemp(pathMod.join(testTmpRoot(), "boss-t15-persist-"));
  try {
    revisions.resetRuns();
    revisions.registerRun(
      "run_persist",
      graph,
      { configId: "lead", mode: "fixed", online: true, candidates: ["lead"] },
      ["A", "B"],
    );
    const refA = {
      projectId: "proj",
      runId: "run_persist",
      revision: 1,
      nodeId: "A",
      attemptId: "att_run_persist_A_1",
      sessionId: "member_A",
      kind: "permit",
      connectionEpoch: 1,
      nativeId: "42",
    };
    revisions.registerPermission("run_persist", refA, "att_run_persist_A_1");
    revisions.proposeRevision(
      "run_persist",
      { nodeIds: ["A"], acceptance: { A: ["重启后的新验收"] }, reason: "重启前修正" },
      "lead",
    );
    const file = pathMod.join(dir, "revision-state.json");
    await revisions.saveRevisionState(file);
    assert.equal(await revisions.loadRevisionState(pathMod.join(dir, "missing.json")), false);

    revisions.resetRuns();
    assert.equal(await revisions.loadRevisionState(file), true);
    const restored = revisions.getRun("run_persist");
    assert.equal(restored.revision, 1);
    assert.equal(restored.pendingPermissions.length, 1);
    assert.equal(revisions.isPermissionAuthorized("run_persist", refA), true);
    // 待处理提案也恢复：重启后仍可按原版本激活。
    const activation = revisions.activateRevision("run_persist", 1);
    assert.equal(activation.revision, 2);
    assert.equal(activation.stalePermissions, 1);
    assert.equal(revisions.isPermissionAuthorized("run_persist", refA), false);
    assert.deepEqual(
      revisions.getRun("run_persist").graph.nodes.find((node) => node.id === "A").acceptance,
      ["重启后的新验收"],
    );

    const before = revisions.exportRevisionState();
    assert.throws(
      () => revisions.restoreRevisionState({ version: 1, runs: [{ runId: "bad" }], proposals: {} }),
      (error) => error.code === "ERR_REVISION_STATE_INVALID",
    );
    assert.throws(
      () => revisions.restoreRevisionState({ version: 2, runs: [], proposals: {} }),
      (error) => error.code === "ERR_REVISION_STATE_INVALID",
    );
    assert.deepEqual(revisions.exportRevisionState(), before);
  } finally {
    revisions.resetRuns();
    await rm(dir, { recursive: true, force: true });
  }
});
