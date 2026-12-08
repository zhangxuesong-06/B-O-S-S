import assert from "node:assert/strict";
import test from "node:test";

import {
  runFixedTeamScenario,
  runRealTeamScenario,
  runStrictTeamScenario,
} from "./scenarios/live-team.mjs";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

test("live_reverse_roundtrip", async () => {
  const result = await runFixedTeamScenario();
  const actual = {
    toolsAtLeastTwo: result.toolsAtLeastTwo,
    overlapObserved: result.overlapObserved,
    realLeadForwardedBoth: result.realLeadForwardedBoth,
    matchedNativeReceipts: result.matchedNativeReceipts,
  };
  assert.deepEqual(actual, {
    toolsAtLeastTwo: true,
    overlapObserved: true,
    realLeadForwardedBoth: true,
    matchedNativeReceipts: 2,
  });
  assert.equal(result.ordinaryTextKeptPending, true);
  console.log(
    resultLine(
      "live_reverse_roundtrip",
      {
        toolsAtLeastTwo: true,
        overlapObserved: true,
        realLeadForwardedBoth: true,
        matchedNativeReceipts: 2,
      },
      actual,
      {
        audit: result.audit,
        leadSources: result.leadSources,
        ordinaryTextKeptPending: result.ordinaryTextKeptPending,
      },
    ),
  );
});

test("strict_user_reverse_roundtrip", async () => {
  const result = await runStrictTeamScenario();
  const actual = {
    bothPending: result.bothPending,
    ordinaryTextKeptPending: result.ordinaryTextKeptPending,
    beforeDecisionExecutions: result.beforeDecision.executions,
    beforeDecisionNativeDecisions: result.beforeDecision.nativeDecisions,
    managementCommand: result.managementCommand,
    afterDecisionExecutions: result.afterDecision.executions,
    afterDecisionNativeDecisions: result.afterDecision.nativeDecisions,
    toolAnswer: result.toolAnswer,
    matchedNativeReceipts: result.matchedNativeReceipts,
    leadForwardedBoth: result.leadForwardedBoth,
  };
  assert.deepEqual(actual, {
    bothPending: true,
    ordinaryTextKeptPending: true,
    beforeDecisionExecutions: 0,
    beforeDecisionNativeDecisions: 0,
    managementCommand: "send-decision",
    afterDecisionExecutions: 1,
    afterDecisionNativeDecisions: 1,
    toolAnswer: "保留末尾换行",
    matchedNativeReceipts: 2,
    leadForwardedBoth: true,
  });
  console.log(
    resultLine(
      "strict_user_reverse_roundtrip",
      {
        bothPending: true,
        ordinaryTextKeptPending: true,
        beforeDecisionExecutions: 0,
        beforeDecisionNativeDecisions: 0,
        managementCommand: "send-decision",
        afterDecisionExecutions: 1,
        afterDecisionNativeDecisions: 1,
        toolAnswer: "保留末尾换行",
        matchedNativeReceipts: 2,
        leadForwardedBoth: true,
      },
      actual,
      {
        beforeDecision: result.beforeDecision,
        afterDecision: result.afterDecision,
        aAnswer: result.aAnswer,
        routerAudit: result.routerAudit,
      },
    ),
  );
});

test("live_real_team", async (t) => {
  if (process.env.BOSS_TEST_LIVE !== "1") {
    t.skip("live flag not set; run with --live");
    return;
  }
  const result = await runRealTeamScenario();
  if (result.blocked) {
    console.log(
      resultLine(
        "live_real_team",
        { live: true, toolsAtLeastTwo: true },
        { live: true, blocked: true, reason: result.blocked, audit: result.audit },
        { status: "blocked", live: true },
      ),
    );
    return;
  }
  const actual = {
    toolsAtLeastTwo: result.toolsAtLeastTwo,
    overlapObserved: result.overlapObserved,
    realLeadForwardedBoth: result.realLeadForwardedBoth,
    matchedNativeReceipts: result.matchedNativeReceipts,
    ordinaryTextKeptPending: result.ordinaryTextKeptPending,
    threeNativeSessions: result.threeNativeSessions,
    bTurnResolved: result.bTurnResolved,
    aTurnResolved: result.aTurnResolved,
    leadForwarded: result.leadForwarded,
    askNative: result.askNative,
    askToolAnswer: result.askToolAnswer,
    userDecisionSource: result.userDecisionSource,
  };
  assert.deepEqual(actual, {
    toolsAtLeastTwo: true,
    overlapObserved: true,
    realLeadForwardedBoth: true,
    matchedNativeReceipts: 2,
    ordinaryTextKeptPending: true,
    threeNativeSessions: true,
    bTurnResolved: true,
    aTurnResolved: true,
    leadForwarded: true,
    askNative: true,
    askToolAnswer: "保留末尾换行",
    userDecisionSource: "simulated-user-management",
  });
  console.log(
    resultLine(
      "live_real_team",
      {
        toolsAtLeastTwo: true,
        overlapObserved: true,
        realLeadForwardedBoth: true,
        matchedNativeReceipts: 2,
        ordinaryTextKeptPending: true,
        threeNativeSessions: true,
        bTurnResolved: true,
        aTurnResolved: true,
        leadForwarded: true,
        askNative: true,
        askToolAnswer: "保留末尾换行",
        userDecisionSource: "simulated-user-management",
      },
      actual,
      {
        live: true,
        nativeSessions: result.nativeSessions,
        askQuestion: result.askQuestion,
        audit: result.audit,
        leadSources: result.leadSources,
        routerAudit: result.routerAudit,
        budget: result.budget,
      },
    ),
  );
});
