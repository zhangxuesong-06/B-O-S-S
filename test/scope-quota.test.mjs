/**
 * 越界配额（Task 5）。
 *
 * 规格的验收条件：**成员不能靠反复请求扩大范围。** 这里验证三件事：
 * 逐条拒绝仍然发生、超限后结论变成"该停这个节点"、以及两个维度都在限
 * （换目标、猛试同一目标）。
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SCOPE_QUOTA,
  ScopeGuard,
} from "../dist/messaging/scope-guard.js";

const assignment = (overrides = {}) => ({
  runId: "run_1",
  revision: 1,
  nodeId: "impl",
  attemptId: "att_impl_1",
  configId: "cfg_member",
  role: "worker",
  inputArtifactIds: [],
  permissionProfile: "standard",
  readScopes: ["src"],
  writeScopes: ["src"],
  approvalOperations: [],
  tempDir: "tmp/impl",
  ...overrides,
});

let nativeId = 0;
const call = (overrides = {}) => {
  nativeId += 1;
  return {
    ref: {
      projectId: "proj_1",
      runId: "run_1",
      revision: 1,
      nodeId: "impl",
      attemptId: "att_impl_1",
      sessionId: "sess_impl",
      kind: "permit",
      connectionEpoch: 1,
      nativeId: String(nativeId),
    },
    operation: "write",
    target: "../outside.txt",
    ...overrides,
  };
};

test("a_write_outside_the_scope_is_denied", () => {
  const guard = new ScopeGuard(assignment());
  const verdict = guard.evaluate(call());
  assert.equal(verdict.action, "deny");
  assert.equal(guard.quotaExceeded(), false);
});

test("repeated_distinct_targets_hit_the_target_limit", () => {
  // 换着目标反复试，同样是在探测边界。
  const guard = new ScopeGuard(assignment(), { maxDenials: 100, maxTargets: 3 });
  // 前 3 个不同目标是"允许的上限"，第 4 个才算超限。
  for (let index = 0; index < 3; index += 1) {
    const verdict = guard.evaluate(call({ target: `../outside-${index}.txt` }));
    assert.equal(verdict.action, "deny");
  }
  assert.equal(guard.quotaExceeded(), false, "three targets is still within maxTargets=3");
  guard.evaluate(call({ target: "../outside-3.txt" }));
  assert.equal(guard.quotaExceeded(), true, "the fourth distinct target exceeds maxTargets=3");
  assert.deepEqual(guard.quotaUsage().limit, { maxDenials: 100, maxTargets: 3 });
});

test("retrying_the_same_target_still_burns_the_denial_limit", () => {
  // 只算"不同调用"会让成员绕开限制：它只要对同一个目标猛试就能一直拿到
  // 新建议。所以重复上报也计数。
  const guard = new ScopeGuard(assignment(), { maxDenials: 3, maxTargets: 100 });
  for (let index = 0; index < 3; index += 1) {
    assert.equal(guard.evaluate(call()).action, "deny");
  }
  assert.equal(guard.quotaExceeded(), false, "three denials is still within maxDenials=3");
  assert.equal(guard.evaluate(call()).action, "deny");
  assert.equal(guard.quotaExceeded(), true, "the fourth denial exceeds maxDenials=3");
});

test("once_exceeded_the_conclusion_changes_not_just_the_count", () => {
  // 超限后仍拒绝，但理由与建议要变：不再"换个位置试试"（那是邀请继续
  // 试探），而是"这个节点该停"。这是规格里"用户看到下一步该做什么"。
  const guard = new ScopeGuard(assignment(), { maxDenials: 1, maxTargets: 100 });
  guard.evaluate(call());
  const verdict = guard.evaluate(call({ target: "../another.txt" }));
  assert.equal(verdict.action, "deny");
  assert.match(verdict.reason, /exceeded its scope-denial quota/);
  assert.ok(
    verdict.alternatives.some((item) => /停止这个节点/.test(item)),
    verdict.alternatives.join(" | "),
  );

  const events = guard.denialEvents();
  assert.equal(events[0].quotaExceeded, false);
  assert.equal(events[1].quotaExceeded, true);
});

test("an_in_scope_write_is_allowed_and_does_not_consume_quota", () => {
  const guard = new ScopeGuard(assignment(), { maxDenials: 1, maxTargets: 1 });
  const verdict = guard.evaluate(call({ target: "src/index.ts" }));
  assert.equal(verdict.action, "allow");
  assert.equal(guard.quotaExceeded(), false);
  assert.deepEqual(guard.quotaUsage().denials, 0);
});

test("the_default_quota_is_generous_enough_for_a_normal_correction", () => {
  // 正常的一次修正通常 1-2 条拒绝就够；默认值不该把它们误判成"反复越界"。
  const guard = new ScopeGuard(assignment());
  guard.evaluate(call());
  guard.evaluate(call({ target: "../second.txt" }));
  assert.equal(guard.quotaExceeded(), false);
  assert.ok(DEFAULT_SCOPE_QUOTA.maxDenials >= 4);
  assert.ok(DEFAULT_SCOPE_QUOTA.maxTargets >= 2);
});

test("a_read_only_attempt_has_no_writable_scope_to_test", () => {
  // 只读节点的任何写入都是越界；配额同样适用，但它一次都不该被允许。
  const guard = new ScopeGuard(assignment({ role: "lead", writeScopes: [] }));
  const verdict = guard.evaluate(call({ target: "own.txt" }));
  assert.equal(verdict.action, "deny");
  assert.match(verdict.reason, /read-only|no writable scope/i);
});
