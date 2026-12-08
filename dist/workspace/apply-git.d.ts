/** Git 增量应用（T21）。 */
import type { ApplyReceipt, ArtifactRef, ScopeProof } from "../core/contracts.js";
export interface GitTarget {
    root: string;
    branch: string | null;
    commit: string;
}
export interface DeliveryPreview {
    target: GitTarget;
    selected: ArtifactRef[];
    patch: string;
    accepted: boolean;
    reason?: string;
}
export interface ApplyGitOptions {
    /** 真实写任务使用 T17 产出的 verified ScopeProof。 */
    proof?: ScopeProof;
    /** 仅测试脚手架；不得用于发布验收。 */
    testOnly?: boolean;
}
export declare function previewGit(target: GitTarget, selected: ArtifactRef[]): Promise<DeliveryPreview>;
export declare function applyGit(preview: DeliveryPreview, approval: {
    apply: boolean;
}, options?: ApplyGitOptions): Promise<ApplyReceipt>;
