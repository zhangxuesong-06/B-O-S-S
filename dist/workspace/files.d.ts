/**
 * 普通文件夹交付（T19）。
 *
 * 默认在未验证 ScopeProof 时拒绝写入；测试可在临时目录使用 testOnly
 * 脚手架验证交付/冲突/恢复逻辑，但不得据此声明写岗位安全。
 */
import type { ApplyReceipt, ArtifactRef, ScopeProof } from "../core/contracts.js";
import { type JournalEntry } from "./write-journal.js";
export interface StageAttempt {
    runId: string;
    nodeId: string;
    attemptId: string;
    storageDir: string;
}
export interface StageInput {
    targetPath: string;
    data: string | Uint8Array;
    mode?: "create" | "replace";
    expectedBeforeSha256?: string | null;
    source: string;
}
export declare function stageFiles(attempt: StageAttempt, input: StageInput[]): Promise<ArtifactRef[]>;
export interface PreviewItem {
    artifact: ArtifactRef;
    targetPath: string;
    currentSha256: string | null;
    status: "ready" | "conflict";
    reason?: string;
}
export interface FilePreview {
    items: PreviewItem[];
    scopeProof: ScopeProof | null;
    journalDir: string;
}
export declare function previewFiles(selection: ArtifactRef[], options: {
    scopeProof?: ScopeProof | null;
    journalDir: string;
}): Promise<FilePreview>;
export type ApplyApproval = boolean | {
    approvedArtifactIds?: string[];
};
export interface ApplyOptions {
    /** 仅用于 T19 合成脚手架；真实产品必须依赖 verified ScopeProof。 */
    testOnly?: boolean;
}
export declare function applyFiles(preview: FilePreview, approval: ApplyApproval, options?: ApplyOptions): Promise<ApplyReceipt>;
export interface RecoveryReport {
    applied: JournalEntry[];
    pending: JournalEntry[];
    conflicts: JournalEntry[];
}
export declare function recoverWrites(runId: string, journalDir: string): Promise<RecoveryReport>;
