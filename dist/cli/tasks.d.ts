/** 任务命令（T14）。 */
import type { RequestRef } from "../core/contracts.js";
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
    /**
     * 草稿阶段已确定的阻塞项。
     *
     * 这个字段名历史上装的是 `graph.blockers`，与"整张图的校验结果"不是一回事。
     * 为了不改既有调用方的行为，`issues` 保持原含义（仍是 blockers），另加
     * `blockers` 与 `validation` 把话说清。判断"图有没有问题"应读 `validation`。
     */
    issues: Issue[];
    /** 草稿阻塞项，与 `issues` 同值；新调用方读这个。 */
    blockers: Issue[];
    /** 后端对整张图的校验结果；与 `validateTask` 一致。 */
    validation: Issue[];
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
    /**
     * 节点状态变化。
     *
     * 只在多节点图运行时发生；单会话运行只有一个窗格，它的状态变化走
     * `onPending` 与运行自身的 status。后端据此发出 `node.status` 事件。
     */
    onNode?: (nodeId: string, status: string) => void | Promise<void>;
    /**
     * 登记某个节点的中止控制器。
     *
     * `attempt.stop` 通过它让正在跑的那个节点收尾；`null` 表示该节点已结束。
     * 节点串行执行，所以任一时刻最多一个有效控制器。
     */
    onAbort?: (nodeId: string, controller: AbortController | null) => void;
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
/**
 * 记录一次用户决定。
 *
 * `requestRef` 给出时按请求寻址：决定只对那一条请求生效，别的成员等着的
 * 请求不会被顺手放行。省略时退化为旧行为（队列表 + 单一 permit 槽），
 * 供尚未携带请求引用的调用方与既有测试使用。
 */
export declare function decideRun(state: ProjectState, runId: string, decision: "approve" | "deny", requestRef?: RequestRef): Promise<{
    ok: true;
    runId: string;
    decision: string;
    file: string;
}>;
/**
 * 记录一条澄清答案。`requestRef` 的语义与 `decideRun` 相同：给出时按请求
 * 寻址，答案只会交给提问的那一条请求。
 */
export declare function answerRun(state: ProjectState, runId: string, text: string, requestRef?: RequestRef): Promise<{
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
