/**
 * 运行版本与尝试（T15）。
 *
 * 修订只影响依赖/产物/验收变化的节点：旧尝试停止，旧许可失效，新尝试
 * 使用新 revision；未受影响节点继续。只有当前 Lead 能提案。
 */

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

/** 仅测试使用：清空运行状态。 */
export function resetRuns(): void {
  runs.clear();
}
