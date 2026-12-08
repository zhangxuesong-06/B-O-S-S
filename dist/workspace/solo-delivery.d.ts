/**
 * 单会话交付（T19 的供应商围栏路线）。
 *
 * 成员在尝试副本里工作，宿主比对副本与基线，只把用户批准的差异写回
 * 用户目录。与 T19 的 AppContainer 路线不同，这里的边界由供应商围栏
 * 保证；回执如实写明这一点，不冒充宿主 ACL 已验证。
 */
import type { ApplyReceipt } from "../core/contracts.js";
export interface SoloChange {
    relativePath: string;
    targetPath: string;
    mode: "create" | "replace";
    beforeSha256: string | null;
    afterSha256: string;
    status: "ready" | "conflict";
    reason?: string;
}
export interface SoloPreview {
    root: string;
    /** 尝试副本；交付时从这里读取成员产物。 */
    workspace: string;
    items: SoloChange[];
    /** 尝试副本里被删除的文件；删除必须单独确认，不随本次交付执行。 */
    deletions: string[];
    /** 宿主注入、已从比对中排除的文件（围栏配置等）。 */
    skippedHostFiles: string[];
}
/**
 * 比对基线与尝试副本，落到用户目录的真实路径，并检查用户是否在运行
 * 期间改过同一文件（改过就报冲突，不覆盖）。
 */
export declare function previewSoloChanges(options: {
    baseRoot: string;
    workspace: string;
    userRoot: string;
}): Promise<SoloPreview>;
export interface SoloApplyResult extends ApplyReceipt {
    /** 交付路线的如实标注：供应商围栏 + 用户逐次批准。 */
    route: "vendor-fence";
    fenceEvidence: string[];
}
/**
 * 应用用户批准的差异。未批准或存在冲突时不写任何文件。
 * `fenceEvidence` 由调用方给出（本次尝试实际写入的围栏规则），
 * 空数组表示无法证明围栏存在，拒绝交付。
 */
export declare function applySoloChanges(preview: SoloPreview, approval: {
    approvedPaths: string[];
}, options: {
    runId: string;
    journalDir: string;
    fenceEvidence: string[];
}): Promise<SoloApplyResult>;
