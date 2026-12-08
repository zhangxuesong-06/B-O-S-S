/**
 * 节点领取与派工结果（T10）。
 *
 * 领取在内存事务中完成：同一节点只有一个新尝试；依赖未完成的节点不释放。
 * 结果必须带非空产物，空交付不算完成。
 */
import type { Assignment } from "../core/contracts.js";
import type { TaskGraph } from "../planning/graph.js";
import { type AssignConfig } from "./assign.js";
export type NodeRunState = "pending" | "running" | "done" | "failed";
export interface DispatchOutcome {
    status: "done" | "failed";
    artifacts: string[];
    evidence?: string[];
    detail?: string;
}
export interface RunSummary {
    runId: string;
    attempts: number;
    nodes: Record<string, {
        state: NodeRunState;
        artifacts: string[];
    }>;
}
export declare function registerRun(runId: string, graph: TaskGraph, configs: AssignConfig[]): void;
export declare function claimReady(runId: string): Assignment[];
export declare function recordDispatch(assignment: Assignment, outcome: DispatchOutcome): void;
export declare function isRoundComplete(runId: string): boolean;
export declare function runSummary(runId: string): RunSummary | null;
/** 仅测试使用：清空内存调度状态。 */
export declare function resetScheduler(): void;
