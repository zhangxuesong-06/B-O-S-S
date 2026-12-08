/** 运行恢复与失效许可核对（T15）。 */
import type { RequestRef } from "../core/contracts.js";
export interface ReconcileResult {
    stale: RequestRef[];
    active: RequestRef[];
    nodes: Record<string, string>;
    stoppedUnknown: boolean;
}
export declare function reconcileRun(runId: string): ReconcileResult;
