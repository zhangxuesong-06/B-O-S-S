import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { qualifyScope } from "../dist/host/scope.js";
import { applyGit, previewGit } from "../dist/workspace/apply-git.js";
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

const lines = (prefix) =>
  Array.from({ length: 30 }, (_, index) => `${prefix}-${index + 1}`);

test("staged_line_preserved", async () => {
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t21")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t21-"));
  const repo = path.join(root, "repo with spaces");
  await mkdir(repo, { recursive: true });
  const client = selectGit(repo, detectGitCandidates());
  assert.equal(runGit(client, ["init", "-b", "main"], repo).exitCode, 0);
  runGit(client, ["config", "core.autocrlf", "false"], repo);
  const file = path.join(repo, "code.txt");
  await writeFile(file, `${lines("base").join("\n")}\n`, "utf8");
  runGit(client, ["add", "-A"], repo);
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
  );

  // 第 2 行暂存，第 11 行未暂存。
  const stagedLines = lines("base");
  stagedLines[1] = "staged-line2";
  await writeFile(file, `${stagedLines.join("\n")}\n`, "utf8");
  runGit(client, ["add", "code.txt"], repo);
  const unstagedLines = [...stagedLines];
  unstagedLines[10] = "unstaged-line11";
  await writeFile(file, `${unstagedLines.join("\n")}\n`, "utf8");
  const indexBefore = runGit(client, ["diff", "--cached", "--binary"], repo).stdout;

  const facts = await inspectWorkspace(repo, { gitCandidates: [client] });
  const base = await captureBase(facts, { files: ["code.txt"] });
  const proof = await qualifyScope(
    {
      id: "cfg_t21_scope",
      candidateId: "cand_t21_scope",
      executable: process.execPath,
      argv: [],
      cwd: null,
      profile: "default",
      version: "test",
      identityHash: "hash-t21-scope",
      transport: "command",
      requestedModel: null,
    },
    { mode: "workspace-write", allowedRoots: [repo], network: "deny" },
    facts,
  );
  assert.equal(proof.verified, true);

  const memberArea = await openAttempt(base, [], proof);
  const memberLines = lines("base");
  memberLines[19] = "member-line20";
  await writeFile(
    path.join(memberArea.path, "code.txt"),
    `${memberLines.join("\n")}\n`,
    "utf8",
  );
  const artifact = await sealAttempt(memberArea);
  await releaseAttempt(memberArea);

  const target = { root: repo, branch: "main", commit: base.commit };
  const preview = await previewGit(target, [artifact]);
  assert.equal(preview.accepted, true);
  const receipt = await applyGit(preview, { apply: true }, { proof });
  assert.equal(receipt.status, "applied");
  const after = (await readFile(file, "utf8")).split("\n");
  const appliedMemberLines = after
    .map((line, index) => (line === "member-line20" ? index + 1 : null))
    .filter((line) => line !== null);
  const indexAfter = runGit(client, ["diff", "--cached", "--binary"], repo).stdout;
  const indexBytesUnchanged = indexAfter === indexBefore;
  assert.equal(indexBytesUnchanged, true);
  assert.deepEqual(appliedMemberLines, [20]);

  // 外部先改同一行，交付必须冲突并保留外部内容。
  const previewAgain = await previewGit(target, [artifact]);
  const external = (await readFile(file, "utf8")).split("\n");
  external[19] = "external-line20";
  await writeFile(file, external.join("\n"), "utf8");
  const conflict = await applyGit(previewAgain, { apply: true }, { proof });
  assert.equal(conflict.status, "conflict");
  assert.equal((await readFile(file, "utf8")).includes("external-line20"), true);

  // 同 OID 但不在目标分支：不接受。
  const wrongBranch = await previewGit(
    { root: repo, branch: "other", commit: base.commit },
    [artifact],
  );
  const sameOidWrongBranchAccepted = wrongBranch.accepted;
  assert.equal(sameOidWrongBranchAccepted, false);

  // 只选依赖 B 而缺 A：不接受；A+B 同选才接受。
  const artifactB = {
    ...artifact,
    id: "art_b",
    parentArtifactIds: [artifact.id],
  };
  const onlyB = await previewGit(target, [artifactB]);
  assert.equal(onlyB.accepted, false);
  const both = await previewGit(target, [artifact, artifactB]);
  assert.equal(both.accepted, true);

  const actual = {
    indexBytesUnchanged,
    appliedMemberLines,
    sameOidWrongBranchAccepted,
  };
  assert.deepEqual(actual, {
    indexBytesUnchanged: true,
    appliedMemberLines: [20],
    sameOidWrongBranchAccepted: false,
  });
  console.log(
    resultLine(
      "staged_line_preserved",
      {
        indexBytesUnchanged: true,
        appliedMemberLines: [20],
        sameOidWrongBranchAccepted: false,
      },
      actual,
      {
        machine: true,
        receipt,
        onlyB: onlyB.reason,
        patchFiles: [...preview.patch.matchAll(/^diff --git a\/(.+?) b\//gm)].map(
          (match) => match[1],
        ),
      },
    ),
  );
});
