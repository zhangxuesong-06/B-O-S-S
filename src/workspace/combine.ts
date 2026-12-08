/** 组合验证（T21）。 */

import { spawnSync } from "node:child_process";

import type { ArtifactRef, BaseRef, ScopeProof } from "../core/contracts.js";
import { openAttempt, releaseAttempt } from "./worktrees.js";

export interface CombinationCheck {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Verification {
  ok: boolean;
  applied: string[];
  checks: CombinationCheck[];
  worktree: string;
}

export async function verifyCombination(
  base: BaseRef,
  artifacts: ArtifactRef[],
  checks: string[],
  proof: ScopeProof,
): Promise<Verification> {
  const area = await openAttempt(base, artifacts, proof);
  const results: CombinationCheck[] = checks.map((command) => {
    const result = spawnSync(command, {
      cwd: area.path,
      shell: true,
      encoding: "utf8",
      timeout: 120_000,
      windowsHide: true,
    });
    return {
      command,
      exitCode: result.status ?? (result.error ? 127 : 1),
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  });
  await releaseAttempt(area);
  return {
    ok: results.every((check) => check.exitCode === 0),
    applied: artifacts.map((artifact) => artifact.id),
    checks: results,
    worktree: area.path,
  };
}
