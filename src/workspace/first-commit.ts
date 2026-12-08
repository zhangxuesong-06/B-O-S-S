/**
 * 无首提交仓库的首个提交（T22）。
 *
 * 用隔离临时索引准备选定版本，只把选定文件写入首棵树；正式索引不动，
 * 其他暂存项与磁盘现状保留。只授权 init 时不产生提交。
 */

import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { WorkspaceFacts } from "../core/contracts.js";
import { detectGitCandidates, runGit, selectGit } from "./git-client.js";

export interface SelectedVersion {
  path: string;
  version: "staged" | "worktree";
}

export interface FirstCommitPreview {
  root: string;
  branch: string;
  tree: string;
  selected: SelectedVersion[];
  clientPath: string;
}

export interface CommitReceipt {
  committed: boolean;
  commit: string | null;
  tree: string;
}

export async function prepareFirstCommit(
  facts: WorkspaceFacts,
  selected: SelectedVersion[],
): Promise<FirstCommitPreview> {
  if (!facts.git) throw new Error("prepareFirstCommit requires a Git workspace");
  if (facts.gitState !== "no-head") {
    throw new Error("repository already has a first commit");
  }
  const root = facts.git.root;
  const branch = facts.git.branch ?? "main";
  const client = selectGit(root, detectGitCandidates());
  const tempIndex = path.join(
    await mkdtemp(path.join(os.tmpdir(), "boss-first-index-")),
    "index",
  );
  const tempClient = {
    ...client,
    env: { ...client.env, GIT_INDEX_FILE: tempIndex },
  };
  const empty = runGit(tempClient, ["read-tree", "--empty"], root);
  if (empty.exitCode !== 0) throw new Error(empty.stderr);

  for (const file of selected) {
    let blob: string;
    if (file.version === "staged") {
      const staged = runGit(client, ["rev-parse", `:${file.path}`], root);
      if (staged.exitCode !== 0) {
        throw new Error(`no staged version for ${file.path}: ${staged.stderr}`);
      }
      blob = staged.stdout.trim();
    } else {
      const data = await readFile(path.join(root, file.path));
      const tempFile = path.join(path.dirname(tempIndex), `blob-${randomUUID()}`);
      await writeFile(tempFile, data);
      const hashed = runGit(client, ["hash-object", "-w", tempFile], root);
      if (hashed.exitCode !== 0) throw new Error(hashed.stderr);
      blob = hashed.stdout.trim();
    }
    const update = runGit(
      tempClient,
      ["update-index", "--add", "--cacheinfo", "100644", blob, file.path],
      root,
    );
    if (update.exitCode !== 0) throw new Error(update.stderr);
  }
  const tree = runGit(tempClient, ["write-tree"], root);
  if (tree.exitCode !== 0) throw new Error(tree.stderr);
  return {
    root,
    branch,
    tree: tree.stdout.trim(),
    selected,
    clientPath: client.path,
  };
}

export async function commitFirst(
  preview: FirstCommitPreview,
  approval: { commit: boolean; message?: string },
): Promise<CommitReceipt> {
  if (!approval.commit) {
    return { committed: false, commit: null, tree: preview.tree };
  }
  const client = selectGit(preview.root, detectGitCandidates());
  const commit = runGit(
    client,
    [
      "-c",
      "user.name=BOSS Test",
      "-c",
      "user.email=boss@example.invalid",
      "commit-tree",
      preview.tree,
      "-m",
      approval.message ?? "initial commit",
    ],
    preview.root,
  );
  if (commit.exitCode !== 0) throw new Error(commit.stderr);
  const oid = commit.stdout.trim();
  const update = runGit(
    client,
    ["update-ref", `refs/heads/${preview.branch}`, oid],
    preview.root,
  );
  if (update.exitCode !== 0) throw new Error(update.stderr);
  return { committed: true, commit: oid, tree: preview.tree };
}
