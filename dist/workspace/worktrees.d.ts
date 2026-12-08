/**
 * Git 独立工作树（T20）。
 *
 * 每个尝试在分离 HEAD 工作树里工作，共用对象库但不改用户分支/索引。
 * 默认要求已验证的写作用域；测试可用 testOnly 脚手架验证 Git 机制。
 */
import type { ArtifactRef, BaseRef, ScopeProof } from "../core/contracts.js";
export interface WorkArea {
    attemptId: string;
    path: string;
    base: BaseRef;
    startCommit: string;
    storageDir: string;
    proof: ScopeProof;
    verified: boolean;
}
export interface OpenAttemptOptions {
    /** 仅用于 T20 合成脚手架；真实写任务必须有 verified ScopeProof。 */
    testOnly?: boolean;
}
export declare function openAttempt(base: BaseRef, approvedInputs: ArtifactRef[], proof: ScopeProof, options?: OpenAttemptOptions): Promise<WorkArea>;
export declare function sealAttempt(area: WorkArea): Promise<ArtifactRef>;
export declare function releaseAttempt(area: WorkArea, _receipt?: unknown): Promise<void>;
