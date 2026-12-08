/**
 * 交付工作流组合（T24）。
 *
 * 合成/产品共用入口：把已验收的产物按依赖顺序预览并应用，重复预览
 * 不会重复写；普通文件夹走 T19，Git 交付由 T21 复核后单独应用。
 */
import type { ApplyReceipt, ArtifactRef, ScopeProof } from "../core/contracts.js";
export interface WorkflowArtifactInput {
    targetPath: string;
    data: string | Uint8Array;
    mode?: "create" | "replace";
    expectedBeforeSha256?: string | null;
    source: string;
}
export interface WorkflowBindings {
    root: string;
    storageDir: string;
    journalDir: string;
    scopeProof?: ScopeProof | null;
    testOnly?: boolean;
    /** 未提供时按“用户尚未决定”处理，不写任何文件。 */
    approval?: boolean | {
        approvedArtifactIds?: string[];
    };
    /** 只批准这些来源的产物；缺省且 approval=true 时批准全部。 */
    selectedSources?: string[];
    /**
     * 产出这些产物的尝试是否已被宿主暂停（范围越界、持续重试等）。
     * 暂停的尝试不能交付：即使产物看起来完整，也要先解除阻塞。
     */
    pausedAttempts?: string[];
    /** 本次交付对应的尝试 ID；用于和 pausedAttempts 比对。 */
    attemptId?: string;
}
export interface WorkflowRunResult {
    format: string;
    artifacts: ArtifactRef[];
    applied: ApplyReceipt;
    reapplied: ApplyReceipt;
    duplicateAppliedArtifacts: number;
    /** 因尝试暂停而拒绝交付时为 true，此时 applied 为空操作。 */
    blockedByPause?: boolean;
}
export declare function runWorkflow(confirmedPlan: {
    runId: string;
    nodeId: string;
    attemptId: string;
    format: string;
    artifacts: WorkflowArtifactInput[];
}, bindings: WorkflowBindings): Promise<WorkflowRunResult>;
