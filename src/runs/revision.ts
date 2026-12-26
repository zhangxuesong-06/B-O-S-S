/**
 * 运行版本与尝试（T15）。
 *
 * 修订只影响依赖/产物/验收变化的节点：旧尝试停止，旧许可失效，新尝试
 * 使用新 revision；未受影响节点继续。只有当前 Lead 能提案。
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { RequestRef } from "../core/contracts.js";
import { requestKey } from "../core/validate.js";
import type { TaskGraph } from "../planning/graph.js";

export interface AttemptState {
  attemptId: string;
  nodeId: string;
  revision: number;
  configId: string;
  status: "running" | "done" | "superseded" | "stopped-unknown";
}

export interface PendingPermission {
  ref: RequestRef;
  attemptId: string;
  nodeId: string;
  revision: number;
  state: "pending" | "stale" | "approved" | "denied";
}

export interface LeadState {
  configId: string;
  mode: "auto" | "fixed";
  online: boolean;
  candidates: string[];
}

export interface RunState {
  runId: string;
  graph: TaskGraph;
  revision: number;
  attempts: AttemptState[];
  pendingPermissions: PendingPermission[];
  lead: LeadState;
}

export interface RevisionChange {
  nodeIds: string[];
  acceptance?: Record<string, string[]>;
  reason: string;
}

export interface RevisionProposal {
  runId: string;
  fromRevision: number;
  toRevision: number;
  affectedNodes: string[];
  proposedBy: string;
  reason: string;
}

export interface ActivationResult {
  runId: string;
  revision: number;
  affectedNodes: string[];
  newAttempts: AttemptState[];
  stalePermissions: number;
  unaffectedNodes: string[];
}

const runs = new Map<string, RunState>();
const proposalChanges = new Map<string, RevisionChange>();

export class RevisionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RevisionError";
    this.code = code;
  }
}

export function registerRun(
  runId: string,
  graph: TaskGraph,
  lead: LeadState,
  nodeIds: string[] = graph.nodes.map((node) => node.id),
): RunState {
  const run: RunState = {
    runId,
    graph: JSON.parse(JSON.stringify(graph)) as TaskGraph,
    revision: graph.revision,
    attempts: nodeIds.map((nodeId, index) => ({
      attemptId: `att_${runId}_${nodeId}_1`,
      nodeId,
      revision: graph.revision,
      configId: `cfg_${index}`,
      status: "running",
    })),
    pendingPermissions: [],
    lead: { ...lead, candidates: [...lead.candidates] },
  };
  runs.set(runId, run);
  return run;
}

export function getRun(runId: string): RunState {
  const run = runs.get(runId);
  if (!run) throw new RevisionError("ERR_RUN_NOT_FOUND", `unknown run ${runId}`);
  return run;
}

export function registerPermission(
  runId: string,
  ref: RequestRef,
  attemptId: string,
): PendingPermission {
  const run = getRun(runId);
  const permission: PendingPermission = {
    ref,
    attemptId,
    nodeId: ref.nodeId,
    revision: ref.revision,
    state: "pending",
  };
  run.pendingPermissions.push(permission);
  return permission;
}

export function currentAttempt(
  runId: string,
  nodeId: string,
): AttemptState | undefined {
  const run = getRun(runId);
  return [...run.attempts]
    .reverse()
    .find(
      (attempt) =>
        attempt.nodeId === nodeId && attempt.status === "running",
    );
}

export function proposeRevision(
  runId: string,
  change: RevisionChange,
  proposedBy: string,
): RevisionProposal {
  const run = getRun(runId);
  if (proposedBy !== run.lead.configId) {
    throw new RevisionError(
      "ERR_NOT_LEAD",
      "only the current Lead can propose a revision",
    );
  }
  const affected = new Set(change.nodeIds);
  for (const nodeId of affected) {
    if (!run.graph.nodes.some((node) => node.id === nodeId)) {
      throw new RevisionError("ERR_UNKNOWN_NODE", `unknown node ${nodeId}`);
    }
  }
  proposalChanges.set(runId, change);
  return {
    runId,
    fromRevision: run.revision,
    toRevision: run.revision + 1,
    affectedNodes: [...affected],
    proposedBy,
    reason: change.reason,
  };
}

export function activateRevision(
  runId: string,
  expectedRevision: number,
  change?: RevisionChange,
): ActivationResult {
  const run = getRun(runId);
  if (run.revision !== expectedRevision) {
    throw new RevisionError(
      "ERR_REVISION_MISMATCH",
      `expected revision ${expectedRevision}, got ${run.revision}`,
    );
  }
  const pendingChange = change ?? proposalChanges.get(runId);
  if (!pendingChange) {
    throw new RevisionError(
      "ERR_NO_PROPOSAL",
      "activateRevision requires a proposed change",
    );
  }
  proposalChanges.delete(runId);
  const nextRevision = run.revision + 1;
  const affected = new Set(pendingChange.nodeIds);
  const newAttempts: AttemptState[] = [];
  let stalePermissions = 0;
  const unaffectedNodes: string[] = [];

  for (const node of run.graph.nodes) {
    if (!affected.has(node.id)) {
      if (run.attempts.some((attempt) => attempt.nodeId === node.id && attempt.status === "running")) {
        unaffectedNodes.push(node.id);
      }
      continue;
    }
    for (const attempt of run.attempts) {
      if (attempt.nodeId === node.id && attempt.status === "running") {
        attempt.status = "superseded";
      }
    }
    for (const permission of run.pendingPermissions) {
      if (permission.nodeId === node.id && permission.state === "pending") {
        permission.state = "stale";
        stalePermissions += 1;
      }
    }
    const attempt: AttemptState = {
      attemptId: `att_${runId}_${node.id}_${nextRevision}`,
      nodeId: node.id,
      revision: nextRevision,
      configId: `cfg_${node.id}_${nextRevision}`,
      status: "running",
    };
    run.attempts.push(attempt);
    newAttempts.push(attempt);
    const nextAcceptance = pendingChange.acceptance?.[node.id];
    if (nextAcceptance) {
      const target = run.graph.nodes.find((candidate) => candidate.id === node.id);
      if (target) target.acceptance = [...nextAcceptance];
    }
  }

  run.revision = nextRevision;
  run.graph.revision = nextRevision;
  return {
    runId,
    revision: nextRevision,
    affectedNodes: [...affected],
    newAttempts,
    stalePermissions,
    unaffectedNodes,
  };
}

export function isPermissionAuthorized(
  runId: string,
  ref: RequestRef,
): boolean {
  const run = getRun(runId);
  const key = requestKey(ref);
  const permission = run.pendingPermissions.find(
    (candidate) => requestKey(candidate.ref) === key,
  );
  if (!permission || permission.state !== "pending") return false;
  const attempt = currentAttempt(runId, permission.nodeId);
  return Boolean(
    attempt &&
      attempt.attemptId === permission.attemptId &&
      attempt.revision === run.revision,
  );
}

/** 可持久化的修订状态快照（跨进程恢复用）。 */
export interface RevisionStateSnapshot {
  version: 1;
  runs: RunState[];
  proposals: Record<string, RevisionChange>;
}

/** 深拷贝当前运行修订状态；不含任何进程内句柄。 */
export function exportRevisionState(): RevisionStateSnapshot {
  return {
    version: 1,
    runs: JSON.parse(JSON.stringify([...runs.values()])) as RunState[],
    proposals: JSON.parse(
      JSON.stringify(Object.fromEntries(proposalChanges.entries())),
    ) as Record<string, RevisionChange>,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 从持久快照恢复修订状态（新进程/重启后重建当前尝试、待决许可与提案）。
 *
 * 校验失败抛出 ERR_REVISION_STATE_INVALID，且不改动当前内存状态。
 */
export function restoreRevisionState(raw: unknown): void {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.runs)) {
    throw new RevisionError(
      "ERR_REVISION_STATE_INVALID",
      "revision state must be { version: 1, runs: [], proposals: {} }",
    );
  }
  if (!isRecord(raw.proposals)) {
    throw new RevisionError(
      "ERR_REVISION_STATE_INVALID",
      "revision state proposals must be an object",
    );
  }
  const restoredRuns = new Map<string, RunState>();
  for (const [index, item] of raw.runs.entries()) {
    if (!isRecord(item) || typeof item.runId !== "string" || !item.runId) {
      throw new RevisionError(
        "ERR_REVISION_STATE_INVALID",
        `revision state runs[${index}].runId must be non-empty`,
      );
    }
    if (!isRecord(item.graph) || !Array.isArray(item.graph.nodes)) {
      throw new RevisionError(
        "ERR_REVISION_STATE_INVALID",
        `revision state runs[${index}].graph is invalid`,
      );
    }
    if (!Array.isArray(item.attempts) || !Array.isArray(item.pendingPermissions)) {
      throw new RevisionError(
        "ERR_REVISION_STATE_INVALID",
        `revision state runs[${index}] must contain attempts and pendingPermissions arrays`,
      );
    }
    if (!isRecord(item.lead) || typeof item.lead.configId !== "string") {
      throw new RevisionError(
        "ERR_REVISION_STATE_INVALID",
        `revision state runs[${index}].lead is invalid`,
      );
    }
    if (restoredRuns.has(item.runId)) {
      throw new RevisionError(
        "ERR_REVISION_STATE_INVALID",
        `duplicate runId in revision state: ${item.runId}`,
      );
    }
    restoredRuns.set(item.runId, JSON.parse(JSON.stringify(item)) as RunState);
  }
  const restoredProposals = new Map<string, RevisionChange>();
  for (const [runId, change] of Object.entries(raw.proposals)) {
    if (!isRecord(change) || !Array.isArray(change.nodeIds)) {
      throw new RevisionError(
        "ERR_REVISION_STATE_INVALID",
        `revision state proposal for ${runId} is invalid`,
      );
    }
    restoredProposals.set(
      runId,
      JSON.parse(JSON.stringify(change)) as RevisionChange,
    );
  }
  runs.clear();
  proposalChanges.clear();
  for (const [runId, run] of restoredRuns) runs.set(runId, run);
  for (const [runId, change] of restoredProposals) {
    proposalChanges.set(runId, change);
  }
}

/** 将当前修订状态以 JSON 写入文件；供跨进程重启恢复。 */
export async function saveRevisionState(file: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(exportRevisionState(), null, 2)}
`, "utf8");
}

/** 从文件装载修订状态；文件不存在返回 false 并保持现有状态不变。 */
export async function loadRevisionState(file: string): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (
      error !== null &&
      typeof error === "object" &&
      (error as { code?: unknown }).code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
  restoreRevisionState(JSON.parse(text));
  return true;
}

/** 仅测试使用：清空运行状态。 */
export function resetRuns(): void {
  runs.clear();
  proposalChanges.clear();
}
