/** 运行恢复与失效许可核对（T15）。 */
import { currentAttempt, getRun, isPermissionAuthorized, } from "./revision.js";
export function reconcileRun(runId) {
    const run = getRun(runId);
    const stale = [];
    const active = [];
    for (const permission of run.pendingPermissions) {
        if (permission.state === "pending") {
            if (isPermissionAuthorized(runId, permission.ref)) {
                active.push(permission.ref);
            }
            else {
                permission.state = "stale";
                stale.push(permission.ref);
            }
        }
        else if (permission.state === "stale") {
            stale.push(permission.ref);
        }
    }
    const nodes = {};
    for (const node of run.graph.nodes) {
        const attempt = currentAttempt(runId, node.id);
        nodes[node.id] = attempt?.status ?? "idle";
    }
    return {
        stale,
        active,
        nodes,
        stoppedUnknown: run.attempts.some((attempt) => attempt.status === "stopped-unknown"),
    };
}
//# sourceMappingURL=reconcile.js.map