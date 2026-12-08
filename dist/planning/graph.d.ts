/**
 * 任务图草案、校验与确认（T09）。
 *
 * 模板只提供可编辑草稿；确认前必须通过节点、依赖、产物、权限、验收和
 * 独立复核校验。确认冻结当前 revision 并计算内容哈希。
 */
import type { PlanRef, WorkspaceFacts } from "../core/contracts.js";
export type GraphState = "draft" | "confirmed";
export type DelegationMode = "auto" | "required" | "lead-only";
export interface GraphNode {
    id: string;
    title: string;
    role: string;
    instruction: string;
    inputs: string[];
    outputs: string[];
    requiredCapabilities: string[];
    workspacePolicy: string;
    permissionProfile: string;
    acceptance: string[];
    /** 可读取的工作区相对范围。 */
    readScopes: string[];
    /** 可写入的工作区相对范围；只读节点为空。 */
    writeScopes: string[];
    /** 范围内仍需逐次审批的命令。 */
    approvalOperations: string[];
    /** 宿主分配的私有临时目录（相对尝试临时根）。 */
    tempDir: string;
    owner?: string | null;
    needsConfirmation?: string[];
}
export interface GraphEdge {
    from: string;
    to: string;
    kind: "depends_on" | "provides";
}
export interface TaskGraph {
    graphId: string;
    revision: number;
    objective: string;
    workspace: {
        root: string;
        mode: "git" | "files" | "plain";
    };
    constraints: Record<string, string>;
    routing: {
        mode: "auto" | "fixed";
        pool: string;
    };
    delegation: {
        mode: DelegationMode;
        minimumWorkers: number;
        workerNodes: string[];
        distinctOwners: string[][];
    };
    nodes: GraphNode[];
    edges: GraphEdge[];
    finalAcceptance: {
        mode: "user" | "auto";
        requiredEvidence: string[];
    };
    state: GraphState;
    hash: string | null;
    /** 草稿阶段已确定、确认时必须处理的阻塞项。 */
    blockers?: Issue[];
}
export interface Issue {
    code: string;
    severity: "error" | "warning";
    message: string;
    nodeId?: string;
    path?: string;
}
export interface GoalInput {
    text: string;
    template?: "single-edit" | "literature" | "change-and-verify";
    deliverables?: string[];
    activity?: "retrieve" | "answer" | "small-change" | "implement" | "publish";
    explicitFileMode?: "files" | "git";
    leadClaimsSolo?: boolean;
    leadRefused?: boolean;
    requireIndependentReview?: boolean;
}
export interface PlanPreferences {
    filePolicy: "auto" | "files" | "git";
    delegation?: DelegationMode;
}
export interface Draft {
    graph: TaskGraph;
    issues: Issue[];
    preview: {
        mode: string;
        nodeCount: number;
        reasons: string[];
        requiresConfirmation: boolean;
        clarifications: string[];
    };
}
export declare class GraphError extends Error {
    readonly issues: Issue[];
    constructor(issues: Issue[]);
}
export declare function validateGraph(graph: TaskGraph): Issue[];
export declare function draftPlan(goal: GoalInput, facts: WorkspaceFacts, preferences: PlanPreferences): Draft;
export declare function confirm(graph: TaskGraph, expectedRevision: number): PlanRef;
