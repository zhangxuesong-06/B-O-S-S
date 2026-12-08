import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { qualifyScope } from "../dist/host/scope.js";
import {
  detectGitCandidates,
  runGit,
  selectGit,
} from "../dist/workspace/git-client.js";
import { captureBase } from "../dist/workspace/git-baseline.js";
import { inspectWorkspace } from "../dist/workspace/inspect.js";
import {
  openAttempt,
  releaseAttempt,
  sealAttempt,
} from "../dist/workspace/worktrees.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const sha = (data) => createHash("sha256").update(data).digest("hex");

test("detached_history_and_binary", async () => {
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t20")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t20-"));
  const repo = path.join(root, "repo with spaces");
  await mkdir(repo, { recursive: true });
  const client = selectGit(repo, detectGitCandidates());
  assert.equal(runGit(client, ["init", "-b", "main"], repo).exitCode, 0);
  assert.equal(
    runGit(client, ["config", "core.autocrlf", "false"], repo).exitCode,
    0,
  );
  await writeFile(path.join(repo, "a.txt"), "base-a\n", "utf8");
  const binary = Buffer.from([0, 1, 2, 255, 128, 64]);
  await writeFile(path.join(repo, "bin.dat"), binary);
  assert.equal(runGit(client, ["add", "-A"], repo).exitCode, 0);
  assert.equal(
    runGit(
      client,
      [
        "-c",
        "user.name=BOSS Test",
        "-c",
        "user.email=boss@example.invalid",
        "commit",
        "-m",
        "base",
      ],
      repo,
    ).exitCode,
    0,
  );

  const facts = await inspectWorkspace(repo, { gitCandidates: [client] });
  const base = await captureBase(facts, { files: ["a.txt", "bin.dat"] });
  const userHead = runGit(client, ["rev-parse", "HEAD"], repo).stdout.trim();
  const userIndex = runGit(client, ["ls-files", "--stage"], repo).stdout;

  const proof = await qualifyScope(
    {
      id: "cfg_t20_scope",
      candidateId: "cand_t20_scope",
      executable: process.execPath,
      argv: [],
      cwd: null,
      profile: "default",
      version: "test",
      identityHash: "hash-t20-scope",
      transport: "command",
      requestedModel: null,
    },
    { mode: "workspace-write", allowedRoots: [repo], network: "deny" },
    facts,
  );
  assert.equal(proof.verified, true);

  const areaA = await openAttempt(base, [], proof);
  await writeFile(path.join(areaA.path, "a.txt"), "A-change\n", "utf8");
  await writeFile(path.join(areaA.path, "a-only.txt"), "A-only\n", "utf8");
  const artifactA = await sealAttempt(areaA);

  const areaB = await openAttempt(base, [artifactA], proof);
  await writeFile(path.join(areaB.path, "b.txt"), "B-only\n", "utf8");
  const artifactB = await sealAttempt(areaB);
  const patchB = await readFile(artifactB.storagePath, "utf8");
  const childContainsParentDeltaTwice = patchB.includes("a-only.txt");
  assert.equal(childContainsParentDeltaTwice, false);

  const userHeadUnchanged =
    runGit(client, ["rev-parse", "HEAD"], repo).stdout.trim() === userHead;
  const userIndexUnchanged =
    runGit(client, ["ls-files", "--stage"], repo).stdout === userIndex;
  assert.equal(userHeadUnchanged, true);
  assert.equal(userIndexUnchanged, true);

  await releaseAttempt(areaA);
  await releaseAttempt(areaB);

  // 释放后从基线+补丁重建，文本与二进制保持一致。
  const restored = await openAttempt(base, [artifactA], proof);
  const restoredText = await readFile(path.join(restored.path, "a.txt"), "utf8");
  const restoredBinary = await readFile(path.join(restored.path, "bin.dat"));
  const restoredBinaryMatches =
    sha(restoredBinary) === sha(binary) && restoredText === "A-change\n";
  assert.equal(restoredBinaryMatches, true);
  await releaseAttempt(restored);

  const actual = {
    userHeadUnchanged,
    userIndexUnchanged,
    childContainsParentDeltaTwice,
    restoredBinaryMatches,
  };
  assert.deepEqual(actual, {
    userHeadUnchanged: true,
    userIndexUnchanged: true,
    childContainsParentDeltaTwice: false,
    restoredBinaryMatches: true,
  });
  console.log(
    resultLine(
      "detached_history_and_binary",
      {
        userHeadUnchanged: true,
        userIndexUnchanged: true,
        childContainsParentDeltaTwice: false,
        restoredBinaryMatches: true,
      },
      actual,
      {
        machine: true,
        baseCommit: base.commit,
        artifactA: artifactA.sha256,
        artifactB: artifactB.sha256,
        patchBFiles: patchB
          .split(/\r?\n/)
          .filter((line) => line.startsWith("diff --git")),
      },
    ),
  );
});
