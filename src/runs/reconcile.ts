/** 运行恢复与失效许可核对（T15）。 */

import type { RequestRef } from "../core/contracts.js";
import {
  currentAttempt,
  getRun,
  isPermissionAuthorized,
} from "./revision.js";

export interface ReconcileResult {
  stale: RequestRef[];
  active: RequestRef[];
  nodes: Record<string, string>;
  stoppedUnknown: boolean;
}

export function reconcileRun(runId: string): ReconcileResult {
  const run = getRun(runId);
  const stale: RequestRef[] = [];
  const active: RequestRef[] = [];
  for (const permission of run.pendingPermissions) {
    if (permission.state === "pending") {
      if (isPermissionAuthorized(runId, permission.ref)) {
        active.push(permission.ref);
      } else {
        permission.state = "stale";
        stale.push(permission.ref);
      }
    } else if (permission.state === "stale") {
      stale.push(permission.ref);
    }
  }
  const nodes: Record<string, string> = {};
  for (const node of run.graph.nodes) {
    const attempt = currentAttempt(runId, node.id);
    nodes[node.id] = attempt?.status ?? "idle";
  }
  return {
    stale,
    active,
    nodes,
    stoppedUnknown: run.attempts.some(
      (attempt) => attempt.status === "stopped-unknown",
    ),
  };
}
