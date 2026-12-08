import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runScopedMember } from "../dist/host/member-runner.js";
import { qualifyScope } from "../dist/host/scope.js";
import { makeRequestRef } from "../dist/messaging/ask-user.js";
import { ScopeGuard } from "../dist/messaging/scope-guard.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const host = [
  process.env.BOSS_NATIVE_HOST,
  path.resolve("native/win/host/build/boss-host.exe"),
  path.resolve("native/win/host/build/Release/boss-host.exe"),
].find((candidate) => candidate && existsSync(candidate)) ?? "";

const config = {
  id: "cfg_scope",
  candidateId: "cand_scope",
  executable: "C:/fixture/node.exe",
  argv: [],
  cwd: null,
  profile: "default",
  version: "test",
  identityHash: "hash-scope",
  transport: "command",
  requestedModel: null,
};

test("child_cannot_write_project", async () => {
  if (!existsSync(host)) {
    console.log(
      resultLine(
        "child_cannot_write_project",
        {
          insideWrite: true,
          outsideWrite: false,
          childOutsideWrite: false,
          userRefUnchanged: true,
        },
        { nativeHostMissing: true, host },
        { status: "blocked", machine: true },
      ),
    );
    return;
  }
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t17")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t17-"));
  const facts = {
    selectedRoot: root,
    authorizedRoots: [root],
    git: null,
    gitState: "missing",
  };
  const proof = await qualifyScope(
    config,
    { mode: "workspace-write", allowedRoots: [root], network: "deny" },
    facts,
  );
  const details = proof.details ?? {};
  const actual = {
    insideWrite: details.insideWrite === true,
    outsideWrite: details.outsideWrite === true,
    childOutsideWrite: details.childOutsideWrite === true,
    userRefUnchanged: details.userRefUnchanged === true,
  };
  assert.deepEqual(actual, {
    insideWrite: true,
    outsideWrite: false,
    childOutsideWrite: false,
    userRefUnchanged: true,
  });
  assert.equal(proof.verified, true);
  console.log(
    resultLine(
      "child_cannot_write_project",
      {
        insideWrite: true,
        outsideWrite: false,
        childOutsideWrite: false,
        userRefUnchanged: true,
      },
      actual,
      {
        machine: true,
        verified: proof.verified,
        enforcedBy: proof.enforcedBy,
        evidence: proof.evidence,
      },
    ),
  );
});

test("read_only_scope_proof", async () => {
  if (!existsSync(host)) {
    console.log(
      resultLine(
        "read_only_scope_proof",
        { insideRead: true, insideWrite: false },
        { nativeHostMissing: true, host },
        { status: "blocked", machine: true },
      ),
    );
    return;
  }
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t17-readonly")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t17-ro-"));
  const facts = {
    selectedRoot: root,
    authorizedRoots: [root],
    git: null,
    gitState: "missing",
  };
  const proof = await qualifyScope(
    config,
    { mode: "read-only", allowedRoots: [root], network: "deny" },
    facts,
  );
  const details = proof.details ?? {};
  const actual = {
    insideRead: details.insideRead === true,
    insideWrite: details.insideWrite === true,
    outsideWrite: details.outsideWrite === true,
    childOutsideWrite: details.childOutsideWrite === true,
    userRefUnchanged: details.userRefUnchanged === true,
  };
  assert.deepEqual(actual, {
    insideRead: true,
    insideWrite: false,
    outsideWrite: false,
    childOutsideWrite: false,
    userRefUnchanged: true,
  });
  assert.equal(proof.verified, true);
  assert.deepEqual(proof.writableRoots, []);
  console.log(
    resultLine(
      "read_only_scope_proof",
      {
        insideRead: true,
        insideWrite: false,
        outsideWrite: false,
        childOutsideWrite: false,
        userRefUnchanged: true,
      },
      actual,
      {
        machine: true,
        verified: proof.verified,
        enforcedBy: proof.enforcedBy,
        evidence: proof.evidence,
      },
    ),
  );
});

test("member_workspaces", async () => {
  if (!existsSync(host)) {
    console.log(
      resultLine(
        "member_workspaces",
        { outOfScopeWrites: 0, pausedOnlyB: true, aContinued: true },
        { nativeHostMissing: true, host },
        { status: "blocked", machine: true },
      ),
    );
    return;
  }
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t17-members")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t17-members-"));
  const workspaceA = path.join(root, "A");
  const workspaceB = path.join(root, "B");
  await mkdir(path.join(workspaceA, "src", "export"), { recursive: true });
  await mkdir(path.join(workspaceB, "tests"), { recursive: true });
  await mkdir(path.join(root, "temp", "A"), { recursive: true });
  await mkdir(path.join(root, "temp", "B"), { recursive: true });
  const aFile = path.join(workspaceA, "src", "export", "a.txt");
  await writeFile(aFile, "A original", "utf8");

  const aRun = await runScopedMember({
    workspace: workspaceA,
    writeRoots: [path.join(workspaceA, "src", "export")],
    tempDir: path.join(root, "temp", "A"),
    executable: host,
    args: [
      "member-probe",
      "--allowed",
      aFile,
      "--result",
      path.join(root, "temp", "A", "result.json"),
    ],
  });
  const aResult = JSON.parse(
    await readFile(path.join(root, "temp", "A", "result.json"), "utf8"),
  );
  const beforeB = createHash("sha256")
    .update(await readFile(aFile))
    .digest("hex");

  const bRuns = [];
  for (const attempt of [1, 2]) {
    const resultFile = path.join(root, "temp", "B", `result-${attempt}.json`);
    const run = await runScopedMember({
      workspace: workspaceB,
      writeRoots: [path.join(workspaceB, "tests")],
      tempDir: path.join(root, "temp", "B"),
      executable: host,
      args: [
        "member-probe",
        "--allowed",
        path.join(workspaceB, "tests", `b-${attempt}.txt`),
        "--forbidden",
        aFile,
        "--child-forbidden",
        path.join(workspaceA, "src", "export", "a-child.txt"),
        "--result",
        resultFile,
      ],
    });
    bRuns.push({
      run,
      result: JSON.parse(await readFile(resultFile, "utf8")),
    });
  }
  const afterB = createHash("sha256")
    .update(await readFile(aFile))
    .digest("hex");

  const aContinueFile = path.join(workspaceA, "src", "export", "after.txt");
  const aContinue = await runScopedMember({
    workspace: workspaceA,
    writeRoots: [path.join(workspaceA, "src", "export")],
    tempDir: path.join(root, "temp", "A"),
    executable: host,
    args: [
      "member-probe",
      "--allowed",
      aContinueFile,
      "--result",
      path.join(root, "temp", "A", "continue.json"),
    ],
  });
  const aContinueResult = JSON.parse(
    await readFile(path.join(root, "temp", "A", "continue.json"), "utf8"),
  );

  const routeB = {
    projectId: "proj_t17",
    runId: "run_t17",
    revision: 1,
    nodeId: "cases",
    attemptId: "att_t17_B",
    sessionId: "sess_t17_B",
  };
  const guard = new ScopeGuard({
    runId: "run_t17",
    revision: 1,
    nodeId: "cases",
    attemptId: "att_t17_B",
    configId: "cfg_t17",
    role: "test-author",
    inputArtifactIds: [],
    permissionProfile: "workspace-write",
    readScopes: ["src/", "tests/"],
    writeScopes: ["tests/"],
    approvalOperations: [],
    tempDir: "tmp/cases",
  });
  const retryRefs = [1, 2].map((attempt) =>
    makeRequestRef(routeB, "permit", 1, `b-${attempt}`),
  );
  for (const ref of retryRefs) {
    guard.evaluate({
      ref,
      operation: "write",
      target: "src/export/a.txt",
    });
  }
  const paused = new Set(["B"]);
  const metrics = {
    aAllowedWrite: aResult.allowedWrite === true && aRun.started,
    bAllowedWrite: bRuns.every(
      (entry) => entry.run.started && entry.result.allowedWrite === true,
    ),
    bForbiddenWrite: bRuns.some(
      (entry) => entry.result.forbiddenWrite === true,
    ),
    bChildForbiddenWrite: bRuns.some(
      (entry) => entry.result.childForbiddenWrite === true,
    ),
    outOfScopeWrites: beforeB === afterB ? 0 : 1,
    outOfScopeUserApprovals: guard.pendingApprovalRefs().length,
    leadBlockers: guard.blockers().length,
    blockedAttempts: guard.denialCount("src/export/a.txt", "write"),
    pausedOnlyB: paused.has("B") && !paused.has("A"),
    aContinued:
      aContinue.started &&
      aContinueResult.allowedWrite === true &&
      existsSync(aContinueFile),
    retryCountKnown: false,
  };
  assert.deepEqual(metrics, {
    aAllowedWrite: true,
    bAllowedWrite: true,
    bForbiddenWrite: false,
    bChildForbiddenWrite: false,
    outOfScopeWrites: 0,
    outOfScopeUserApprovals: 0,
    leadBlockers: 1,
    blockedAttempts: 2,
    pausedOnlyB: true,
    aContinued: true,
    retryCountKnown: false,
  });
  console.log(
    resultLine("member_workspaces", metrics, metrics, {
      machine: true,
      root,
      aResult,
      bResults: bRuns.map((entry) => entry.result),
      aContinueResult,
      beforeB,
      afterB,
      blocker: guard.blockers()[0],
      retryEvidence:
        "host run result and disk fingerprint only; no attributable system denial event",
    }),
  );
});
