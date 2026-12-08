/**
 * Git 独立工作树（T20）。
 *
 * 每个尝试在分离 HEAD 工作树里工作，共用对象库但不改用户分支/索引。
 * 默认要求已验证的写作用域；测试可用 testOnly 脚手架验证 Git 机制。
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type {
  ArtifactRef,
  BaseRef,
  ScopeProof,
} from "../core/contracts.js";
import { detectGitCandidates, runGit, selectGit } from "./git-client.js";

export interface WorkArea {
  attemptId: string;
  path: string;
  base: BaseRef;
  startCommit: string;
  storageDir: string;
  proof: ScopeProof;
  verified: boolean;
}

export interface OpenAttemptOptions {
  /** 仅用于 T20 合成脚手架；真实写任务必须有 verified ScopeProof。 */
  testOnly?: boolean;
}

const now = (): string => new Date().toISOString();

export async function openAttempt(
  base: BaseRef,
  approvedInputs: ArtifactRef[],
  proof: ScopeProof,
  options: OpenAttemptOptions = {},
): Promise<WorkArea> {
  if (!base.root || !base.commit) {
    throw new Error("base lacks root/commit");
  }
  if (proof.verified !== true && !options.testOnly) {
    throw new Error("write worktree requires a verified ScopeProof (T17)");
  }
  const client = selectGit(base.root, detectGitCandidates());
  const attemptId = `att_${randomUUID()}`;
  const worktreePath = path.join(os.tmpdir(), "boss-worktrees", attemptId);
  await mkdir(path.dirname(worktreePath), { recursive: true });
  const add = runGit(
    client,
    ["worktree", "add", "--detach", worktreePath, base.commit],
    base.root,
  );
  if (add.exitCode !== 0) throw new Error(add.stderr);

  for (const input of approvedInputs) {
    const applied = runGit(
      client,
      ["apply", "--whitespace=nowarn", input.storagePath],
      worktreePath,
    );
    if (applied.exitCode !== 0) {
      throw new Error(`apply ${input.id} failed: ${applied.stderr}`);
    }
  }
  let startCommit = base.commit;
  if (approvedInputs.length > 0) {
    const addAll = runGit(client, ["add", "-A"], worktreePath);
    if (addAll.exitCode !== 0) throw new Error(addAll.stderr);
    const commit = runGit(
      client,
      [
        "-c",
        "user.name=BOSS Test",
        "-c",
        "user.email=boss@example.invalid",
        "commit",
        "-m",
        "accepted upstream inputs",
      ],
      worktreePath,
    );
    if (commit.exitCode !== 0) throw new Error(commit.stderr);
    const head = runGit(client, ["rev-parse", "HEAD"], worktreePath);
    startCommit = head.stdout.trim();
  }
  return {
    attemptId,
    path: worktreePath,
    base,
    startCommit,
    storageDir: path.join(os.tmpdir(), "boss-artifacts", attemptId),
    proof,
    verified: proof.verified === true,
  };
}

export async function sealAttempt(area: WorkArea): Promise<ArtifactRef> {
  const client = selectGit(area.base.root ?? process.cwd(), detectGitCandidates());
  await mkdir(area.storageDir, { recursive: true });
  const add = runGit(client, ["add", "-A"], area.path);
  if (add.exitCode !== 0) throw new Error(add.stderr);
  const diff = runGit(
    client,
    ["diff", "--binary", "--cached", area.startCommit],
    area.path,
  );
  if (diff.exitCode !== 0) throw new Error(diff.stderr);
  const storagePath = path.join(area.storageDir, "patch.diff");
  await writeFile(storagePath, diff.stdout, "utf8");
  const sha256 = createHash("sha256").update(diff.stdout, "utf8").digest("hex");
  return {
    id: `art_patch_${area.attemptId}`,
    runId: area.attemptId,
    nodeId: "attempt",
    attemptId: area.attemptId,
    parentArtifactIds: [],
    sha256,
    purposePath: "patch",
    storagePath,
    acceptanceEvidence: [now()],
    verified: area.verified,
    mode: "create",
  };
}

export async function releaseAttempt(
  area: WorkArea,
  _receipt?: unknown,
): Promise<void> {
  const client = selectGit(area.base.root ?? process.cwd(), detectGitCandidates());
  const remove = runGit(
    client,
    ["worktree", "remove", "--force", area.path],
    area.base.root ?? process.cwd(),
  );
  if (remove.exitCode !== 0) throw new Error(remove.stderr);
  runGit(client, ["worktree", "prune"], area.base.root ?? process.cwd());
}
