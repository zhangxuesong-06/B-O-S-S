/**
 * 尝试工作区准备与受限成员启动（T10 → T17 → T23）。
 *
 * 每个 Assignment 得到独立工作区副本和临时目录；writeScopes 映射到
 * 该副本内部，成员由 boss-host 以 AppContainer 启动。工作区外、其他
 * 尝试的副本和用户原目录都不在授权范围内。
 */

import { cp, mkdir } from "node:fs/promises";
import path from "node:path";

import type { Assignment } from "../core/contracts.js";
import { runScopedMember, type ScopedMemberRun } from "./member-runner.js";

export interface PreparedAttempt {
  assignment: Assignment;
  workspace: string;
  tempDir: string;
  writableRoots: string[];
  readableRoots: string[];
}

const attemptDir = (attemptRoot: string, assignment: Assignment): string =>
  path.join(attemptRoot, "attempts", assignment.attemptId);

const scopePath = (workspace: string, scope: string): string =>
  path.resolve(workspace, scope.replace(/\\/g, "/"));

export async function prepareAttemptWorkspace(options: {
  baseRoot: string;
  attemptRoot: string;
  assignment: Assignment;
  copyBase?: boolean;
}): Promise<PreparedAttempt> {
  const { baseRoot, attemptRoot, assignment } = options;
  const root = attemptDir(attemptRoot, assignment);
  const workspace = path.join(root, "workspace");
  const tempDir = path.join(root, "tmp");
  await mkdir(workspace, { recursive: true });
  await mkdir(tempDir, { recursive: true });
  if (options.copyBase !== false) {
    await cp(baseRoot, workspace, { recursive: true, force: true });
  }
  const writableRoots = assignment.writeScopes.map((scope) =>
    scopePath(workspace, scope),
  );
  for (const root of writableRoots) {
    await mkdir(root, { recursive: true });
  }
  return {
    assignment,
    workspace,
    tempDir,
    writableRoots,
    readableRoots: assignment.readScopes.map((scope) =>
      scopePath(workspace, scope),
    ),
  };
}

export async function runAssignmentMember(
  assignment: Assignment,
  options: {
    baseRoot: string;
    attemptRoot: string;
    executable: string;
    args: string[];
    env?: Record<string, string>;
    copyBase?: boolean;
  },
): Promise<ScopedMemberRun & { prepared: PreparedAttempt }> {
  const prepared = await prepareAttemptWorkspace({
    baseRoot: options.baseRoot,
    attemptRoot: options.attemptRoot,
    assignment,
    copyBase: options.copyBase,
  });
  const run = await runScopedMember({
    workspace: prepared.workspace,
    writeRoots: prepared.writableRoots,
    readRoots: prepared.readableRoots,
    tempDir: prepared.tempDir,
    executable: options.executable,
    args: options.args,
    env: options.env,
  });
  return { ...run, prepared };
}
