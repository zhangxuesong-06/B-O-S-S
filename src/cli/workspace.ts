/** 工作区命令（T18/T26 验收 11）：用包内 Git 在原目录建仓并做首提交。 */

import { existsSync } from "node:fs";
import path from "node:path";

import { detectGitCandidates, runGit, selectGit } from "../workspace/git-client.js";

export interface InitWorkspaceResult {
  root: string;
  branch: string;
  commit: string;
  included: string[];
  git: { path: string; version: string | null; source: string };
}

export async function initWorkspace(options: {
  root: string;
  branch: string;
  include: string[];
  approve: boolean;
}): Promise<InitWorkspaceResult> {
  if (!options.approve) {
    throw new Error("repository initialization requires --yes (user approval)");
  }
  const root = path.resolve(options.root);
  if (existsSync(path.join(root, ".git"))) {
    throw new Error(`repository already initialized: ${path.join(root, ".git")}`);
  }
  const client = selectGit(root, detectGitCandidates());
  const init = runGit(client, ["init", "-b", options.branch], root);
  if (init.exitCode !== 0) throw new Error(init.stderr || "git init failed");

  const included = options.include
    .map((entry) => entry.replace(/\\/g, "/").trim())
    .filter(Boolean);
  for (const relative of included) {
    const resolved = path.resolve(root, relative);
    const rel = path.relative(root, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`file is outside the selected directory: ${relative}`);
    }
  }
  if (included.length > 0) {
    const add = runGit(client, ["add", "--", ...included], root);
    if (add.exitCode !== 0) throw new Error(add.stderr || "git add failed");
    const commit = runGit(
      client,
      [
        "-c",
        "user.name=BOSS Local",
        "-c",
        "user.email=boss@local.invalid",
        "commit",
        "-m",
        "initial commit from approved files",
      ],
      root,
    );
    if (commit.exitCode !== 0) throw new Error(commit.stderr || "git commit failed");
  }
  const head = runGit(client, ["rev-parse", "HEAD"], root);
  return {
    root,
    branch: options.branch,
    commit: head.exitCode === 0 ? head.stdout.trim() : "",
    included,
    git: { path: client.path, version: client.version, source: client.source },
  };
}