/**
 * 写权限与边界证据（Task 5）。
 *
 * 规格要求"写角色必须有已验证的 ScopeProof，未知证据降级只读或阻塞"。核实
 * 后发现这条现在**无法完整执行**：四个适配器探测时都返回 `scope: null`，
 * 生产 `ScopeProof` 的唯一来源 `qualifyScope` 只有测试在调用。照字面执行会
 * 让所有写节点立刻只读。
 *
 * 所以当前执行的是能验证的那一部分，测试把四档语义都钉住——包括"没有证据"
 * 这一档被单独命名（不是 granted），等探测接通后把它改成降级时，这些测试
 * 会指出改的是哪一条。
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  makeAssignment,
  writeAuthorityFor,
} from "../dist/scheduler/assign.js";

const node = (overrides = {}) => ({
  id: "implement",
  title: "实现",
  role: "worker",
  instruction: "i",
  inputs: [],
  outputs: [],
  requiredCapabilities: [],
  workspacePolicy: "w",
  permissionProfile: "standard",
  acceptance: [],
  readScopes: ["src"],
  writeScopes: ["src"],
  approvalOperations: [],
  tempDir: "tmp/implement",
  ...overrides,
});

const config = (scope) => ({
  configId: "cfg_1",
  product: "P",
  roles: ["*"],
  capacity: 1,
  active: 0,
  capabilities: { configId: "cfg_1", capabilities: {}, ...(scope ? { scope } : {}) },
});

const proof = (overrides = {}) => ({
  writableRoots: ["C:\work"],
  policy: "workspace-write",
  enforcedBy: "appcontainer",
  parentChildTested: true,
  evidence: ["父进程写入成功", "子进程越界被拒"],
  checkedAt: "2026-12-10T00:00:00.000Z",
  ...overrides,
});

test("a_verified_scope_proof_grants_write", () => {
  const authority = writeAuthorityFor(config(proof({ verified: true })));
  assert.equal(authority.kind, "granted");
  assert.match(authority.reason, /appcontainer/);
});

test("a_failed_scope_proof_downgrades_to_read_only", () => {
  // 有证据且明确未通过：这一档是确定的，必须拦住。
  const authority = writeAuthorityFor(
    config(proof({ verified: false, unverifiedReasons: ["appcontainer unavailable"] })),
  );
  assert.equal(authority.kind, "read-only");
  assert.match(authority.reason, /appcontainer unavailable/);
});

test("a_proof_without_the_verified_flag_is_read_only", () => {
  // `verified` 缺席不等于通过：只有明确 true 才算。
  const withoutFlag = proof();
  delete withoutFlag.verified;
  assert.equal(writeAuthorityFor(config(withoutFlag)).kind, "read-only");
});

test("a_missing_proof_is_unverified_not_granted", () => {
  // 当前所有配置都走这一档。它单独命名，避免被当成 granted 混过去。
  const authority = writeAuthorityFor(config(null));
  assert.equal(authority.kind, "unverified");
  assert.match(authority.reason, /no scope proof/);
});

test("an_unverified_config_still_gets_its_write_scopes", () => {
  // 现状：没有证据时保持授予，否则产品写不了任何文件。这一档是已知欠账，
  // 不是设计意图——探测接通后应改为降级。
  const assignment = makeAssignment(
    "run_1",
    1,
    node(),
    config(null),
    "att_1",
  );
  assert.deepEqual(assignment.writeScopes, ["src"]);
});

test("a_read_only_config_gets_no_write_scopes_at_all", () => {
  // 证据被判为不可信时，分配里连写范围都不该出现——下游围栏据此只读。
  const assignment = makeAssignment(
    "run_1",
    1,
    node(),
    config(proof({ verified: false })),
    "att_1",
  );
  assert.deepEqual(assignment.writeScopes, []);
  // 读范围不受影响：这次尝试仍然可以看。
  assert.deepEqual(assignment.readScopes, ["src"]);
});

test("a_verified_config_keeps_its_write_scopes", () => {
  const assignment = makeAssignment(
    "run_1",
    1,
    node(),
    config(proof({ verified: true })),
    "att_1",
  );
  assert.deepEqual(assignment.writeScopes, ["src"]);
});

test("a_probe_that_never_ran_is_unverified_not_read_only", () => {
  // `qualifyScope` 在"宿主不存在"与"探测跑了但边界不成立"两种情况下都返回
  // `verified: false`。只看 `verified` 会把前者也降级——那会让没有原生宿主
  // 支持的机器写不了任何文件。
  //
  // `parentChildTested` 区分两者：没有宿主时为 false，探测真跑过时为 true。
  const noHost = proof({ verified: false, parentChildTested: false, unverifiedReasons: ["native scope host not found"] });
  const authority = writeAuthorityFor(config(noHost));
  assert.equal(authority.kind, "unverified");
  assert.match(authority.reason, /did not run/);

  // 这一档保持授予——与改动前的行为一致，不让任何机器因为这次改动失去写能力。
  const assignment = makeAssignment("run_1", 1, node(), config(noHost), "att_1");
  assert.deepEqual(assignment.writeScopes, ["src"]);
});

test("a_probe_that_ran_and_failed_downgrades_to_read_only", () => {
  // 反向：探测确实跑过（parentChildTested true）但边界不成立，必须拦住。
  const failedProbe = proof({
    verified: false,
    parentChildTested: true,
    unverifiedReasons: ["child process escaped the writable root"],
  });
  const authority = writeAuthorityFor(config(failedProbe));
  assert.equal(authority.kind, "read-only");
  assert.match(authority.reason, /ran and did not verify/);

  const assignment = makeAssignment("run_1", 1, node(), config(failedProbe), "att_1");
  assert.deepEqual(assignment.writeScopes, []);
});
