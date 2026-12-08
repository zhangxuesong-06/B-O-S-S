/** 按授权在原目录建仓（T22）。 */

import path from "node:path";

import type { WorkspaceFacts } from "../core/contracts.js";
import { detectGitCandidates, runGit, selectGit } from "./git-client.js";
import { inspectWorkspace } from "./inspect.js";

export interface InitProposal {
  root: string;
  branch?: string;
}

export interface InitApproval {
  init: boolean;
  firstCommit?: boolean;
}

export async function initProject(
  proposal: InitProposal,
  approval: InitApproval,
): Promise<WorkspaceFacts> {
  if (!approval.init) throw new Error("repository initialization was not approved");
  const root = path.resolve(proposal.root);
  const client = selectGit(root, detectGitCandidates());
  const init = runGit(client, ["init", "-b", proposal.branch ?? "main"], root);
  if (init.exitCode !== 0) throw new Error(init.stderr);
  return inspectWorkspace(root, { gitCandidates: [client] });
}
