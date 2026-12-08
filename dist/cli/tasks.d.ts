/** 任务命令（T14）。 */
import { type SoloPending } from "../app/solo-run.js";
import { type TeamRunResult } from "../app/team-run.js";
import { type Issue } from "../planning/graph.js";
import type { ProjectState, ProjectRunState } from "./settings.js";
export interface TaskSummary {
    graphId: string;
    revision: number;
    state: string;
    objective: string;
    nodeCount: number;
    issues: Issue[];
    preview: {
        mode: string;
        requiresConfirmation: boolean;
        clarifications: string[];
    };
}
export declare function createTask(state: ProjectState, template: "single-edit" | "literature" | "change-and-verify", goal: string): Promise<TaskSummary>;
export declare function showTask(state: ProjectState, graphId: string): TaskSummary;
export declare function validateTask(state: ProjectState, graphId: string): Issue[];
export declare function confirmTask(state: ProjectState, graphId: string): Promise<{
    graphId: string;
    revision: number;
    hash: string;
}>;
export interface RunTaskOptions {
    onStarted?: (run: ProjectRunState) => void | Promise<void>;
    onPending?: (pending: SoloPending[]) => void | Promise<void>;
    baseFrom?: string;
    seed?: {
        seedFiles: Array<{
            relativePath: string;
            sourcePath: string;
        }>;
        prerequisites: string[];
    };
}
export declare function runTask(state: ProjectState, graphId: string, options?: RunTaskOptions): Promise<{
    runId: string;
    graphId: string;
    revision: number;
    daemonCount: 1;
    pendingRequests: ProjectRunState["pendingRequests"];
    status: ProjectRunState["status"];
    reason?: string;
    team?: TeamRunResult;
}>;
/**
 * 交付一次真实会话的差异。批准前只读预览；批准时逐项核对用户原文件，
 * 运行期间被改过的文件报冲突、不覆盖。
 */
export declare function deliverRun(state: ProjectState, runId: string, options: {
    decision: "approve" | "deny";
    selectedPaths?: string[];
}): Promise<{
    runId: string;
    decision: string;
    delivery: ProjectRunState["delivery"];
    operations: Array<{
        path: string;
        status: string;
    }>;
}>;
export declare function decideRun(state: ProjectState, runId: string, decision: "approve" | "deny"): Promise<{
    ok: true;
    runId: string;
    decision: string;
    file: string;
}>;
export declare function answerRun(state: ProjectState, runId: string, text: string): Promise<{
    ok: true;
    runId: string;
    answer: string;
    file: string;
}>;
export declare function watchRun(state: ProjectState, runId: string): Promise<{
    runId: string;
    graphId: string;
    revision: number;
    daemonCount: 1;
    daemonInstanceId: string;
    pendingRequests: ProjectRunState["pendingRequests"];
    status: ProjectRunState["status"];
    reason?: string;
    mode?: "live" | "synthetic";
    /** 重开时的同屏内容（若该运行有真实会话）。 */
    view?: {
        lines: string[];
        panes: number;
    };
    /** 交付状态；`run deliver` 用同一份。 */
    delivery?: ProjectRunState["delivery"];
    /** 多节点运行的宿主验收记录。 */
    verification?: ProjectRunState["verification"];
    team?: TeamRunResult;
}>;
