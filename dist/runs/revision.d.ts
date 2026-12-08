/**
 * 运行版本与尝试（T15）。
 *
 * 修订只影响依赖/产物/验收变化的节点：旧尝试停止，旧许可失效，新尝试
 * 使用新 revision；未受影响节点继续。只有当前 Lead 能提案。
 */
import type { RequestRef } from "../core/contracts.js";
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
export declare class RevisionError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export declare function registerRun(runId: string, graph: TaskGraph, lead: LeadState, nodeIds?: string[]): RunState;
export declare function getRun(runId: string): RunState;
export declare function registerPermission(runId: string, ref: RequestRef, attemptId: string): PendingPermission;
export declare function currentAttempt(runId: string, nodeId: string): AttemptState | undefined;
export declare function proposeRevision(runId: string, change: RevisionChange, proposedBy: string): RevisionProposal;
export declare function activateRevision(runId: string, expectedRevision: number, change?: RevisionChange): ActivationResult;
export declare function isPermissionAuthorized(runId: string, ref: RequestRef): boolean;
/** 仅测试使用：清空运行状态。 */
export declare function resetRuns(): void;
