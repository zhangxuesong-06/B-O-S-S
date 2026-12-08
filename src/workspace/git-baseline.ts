/** Git 任务基线（T20）。 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { BaseRef, WorkspaceFacts } from "../core/contracts.js";
import {
  detectGitCandidates,
  runGit,
  selectGit,
} from "./git-client.js";

const sha256 = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

export interface BaseSelection {
  files: string[];
}

export async function captureBase(
  facts: WorkspaceFacts,
  selection: BaseSelection,
): Promise<BaseRef> {
  if (!facts.git) throw new Error("captureBase requires a Git workspace");
  const client = selectGit(facts.git.root, detectGitCandidates());
  const commit = runGit(client, ["rev-parse", "HEAD"], facts.git.root);
  if (commit.exitCode !== 0) throw new Error(commit.stderr);
  const branch = runGit(client, ["rev-parse", "--abbrev-ref", "HEAD"], facts.git.root);
  const staged = runGit(client, ["diff", "--cached", "--name-only"], facts.git.root);
  const files: BaseRef["files"] = [];
  for (const file of selection.files) {
    const absolute = path.resolve(facts.git.root, file);
    try {
      const data = await readFile(absolute);
      files.push({
        path: file,
        version: "worktree",
        sha256: sha256(data),
      });
    } catch {
      files.push({ path: file, version: "missing", sha256: "" });
    }
  }
  return {
    files,
    stagedPaths:
      staged.exitCode === 0
        ? staged.stdout.split(/\r?\n/).filter((line) => line.length > 0)
        : [],
    upstreamDeltaId: commit.stdout.trim(),
    root: facts.git.root,
    commit: commit.stdout.trim(),
    branch: branch.exitCode === 0 ? branch.stdout.trim() : null,
    clientPath: client.path,
  };
}
