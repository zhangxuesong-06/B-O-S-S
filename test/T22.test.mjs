import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  detectGitCandidates,
  runGit,
  selectGit,
} from "../dist/workspace/git-client.js";
import {
  commitFirst,
  prepareFirstCommit,
} from "../dist/workspace/first-commit.js";
import { initProject } from "../dist/workspace/init-project.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

test("unborn_index_survives", async () => {
  const root = process.env.BOSS_TEST_ROOT
    ? path.resolve(process.env.BOSS_TEST_ROOT, "t22")
    : await mkdtemp(path.join(os.tmpdir(), "boss-t22-"));
  const repo = path.join(root, "repo");
  await mkdir(repo, { recursive: true });
  const facts = await initProject(
    { root: repo, branch: "main" },
    { init: true, firstCommit: false },
  );
  const client = selectGit(repo, detectGitCandidates());

  // x 的暂存版是 A，磁盘版是 B；y 另行暂存。
  await writeFile(path.join(repo, "x"), "A\n", "utf8");
  assert.equal(runGit(client, ["add", "x"], repo).exitCode, 0);
  await writeFile(path.join(repo, "y"), "Y\n", "utf8");
  assert.equal(runGit(client, ["add", "y"], repo).exitCode, 0);
  await writeFile(path.join(repo, "x"), "B\n", "utf8");

  const preview = await prepareFirstCommit(facts, [
    { path: "x", version: "staged" },
  ]);
  const receipt = await commitFirst(preview, { commit: true });
  assert.equal(receipt.committed, true);
  const treePaths = runGit(
    client,
    ["ls-tree", "-r", "--name-only", receipt.commit],
    repo,
  )
    .stdout.split(/\r?\n/)
    .filter((line) => line.length > 0);
  assert.deepEqual(treePaths, ["x"]);
  const staged = runGit(client, ["ls-files", "--stage"], repo).stdout;
  const unselectedYStaged = staged.includes("\ty");
  assert.equal(unselectedYStaged, true);
  assert.equal(await readFile(path.join(repo, "x"), "utf8"), "B\n");

  // 选择磁盘版 B 时，首棵树内容也是 B。
  const repo2 = path.join(root, "repo-worktree-version");
  await mkdir(repo2, { recursive: true });
  const facts2 = await initProject(
    { root: repo2, branch: "main" },
    { init: true },
  );
  const client2 = selectGit(repo2, detectGitCandidates());
  await writeFile(path.join(repo2, "x"), "A\n", "utf8");
  runGit(client2, ["add", "x"], repo2);
  await writeFile(path.join(repo2, "x"), "B\n", "utf8");
  const preview2 = await prepareFirstCommit(facts2, [
    { path: "x", version: "worktree" },
  ]);
  const receipt2 = await commitFirst(preview2, { commit: true });
  const content2 = runGit(
    client2,
    ["cat-file", "-p", `${receipt2.commit}:x`],
    repo2,
  ).stdout;
  assert.equal(content2, "B\n");

  // 只授权 init 的仓库没有提交。
  const repo3 = path.join(root, "repo-init-only");
  await mkdir(repo3, { recursive: true });
  await initProject({ root: repo3, branch: "main" }, { init: true });
  const client3 = selectGit(repo3, detectGitCandidates());
  const head = runGit(client3, ["rev-parse", "--verify", "HEAD"], repo3);
  const initOnlyCommitCount = head.exitCode === 0 ? 1 : 0;
  assert.equal(initOnlyCommitCount, 0);

  const actual = {
    firstTreePaths: treePaths,
    unselectedYStaged,
    initOnlyCommitCount,
  };
  assert.deepEqual(actual, {
    firstTreePaths: ["x"],
    unselectedYStaged: true,
    initOnlyCommitCount: 0,
  });
  console.log(
    resultLine(
      "unborn_index_survives",
      {
        firstTreePaths: ["x"],
        unselectedYStaged: true,
        initOnlyCommitCount: 0,
      },
      actual,
      {
        machine: true,
        commit: receipt.commit,
        tree: receipt.tree,
        worktreeVersion: content2,
      },
    ),
  );
});
