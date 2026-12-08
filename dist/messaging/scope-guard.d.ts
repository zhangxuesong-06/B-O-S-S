/**
 * 节点范围守卫（T12）。
 *
 * 每次调用先按确认图中该尝试的 readScopes/writeScopes 判定；范围外
 * 写入直接由宿主拒绝，不生成用户审批。同一原始调用的重复上报不增加
 * 汇总次数；不同原生调用各留一份拒绝。Lead 只看到每尝试一项阻塞。
 */
import type { Assignment, RequestRef } from "../core/contracts.js";
export type ScopeOperation = "read" | "write" | "execute";
export interface ScopeCall {
    ref: RequestRef;
    operation: ScopeOperation;
    /** 文件/目录的相对路径；execute 时填命令。 */
    target: string;
}
export type ScopeVerdict = {
    action: "allow";
    normalizedTarget: string;
} | {
    action: "approval";
    normalizedTarget: string;
    requestKey: string;
} | {
    action: "deny";
    normalizedTarget: string;
    reason: string;
    alternatives: string[];
    callKey: string;
};
export interface ScopeBlocker {
    attemptId: string;
    nodeId: string;
    target: string;
    operation: ScopeOperation;
    count: number;
    reason: string;
    alternatives: string[];
}
/**
 * 可归属的拒绝事件：说明是谁、在哪次尝试、哪个原生调用被拒。
 * 界面据此显示“某成员被宿主拒绝”，而不是笼统的“命令失败”。
 */
export interface ScopeDenialEvent {
    attemptId: string;
    nodeId: string;
    sessionId: string;
    nativeId: string;
    operation: ScopeOperation;
    target: string;
    reason: string;
    alternatives: string[];
    /** 同一原始调用被重复上报时仍为 true，便于界面标注重试。 */
    repeated: boolean;
}
export declare class ScopeGuard {
    #private;
    readonly assignment: Assignment;
    constructor(assignment: Assignment);
    evaluate(call: ScopeCall): ScopeVerdict;
    /** 按发生顺序返回全部可归属拒绝事件。 */
    denialEvents(): ScopeDenialEvent[];
    denialCount(target: string, operation: ScopeOperation): number;
    pendingApprovalRefs(): RequestRef[];
    /** 每个尝试只报一项阻塞，汇总所有被拒调用。 */
    blockers(): ScopeBlocker[];
}
