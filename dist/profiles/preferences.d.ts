/**
 * 偏好导出与换机重绑（T03）。
 *
 * 导入的是项目偏好，不是本机授权。旧机器的授权指纹、凭据与绝对路径
 * 不进入新机器；每个被识别的配置都要重新授予执行范围。
 */
import type { Candidate } from "../core/contracts.js";
export interface ProjectPreferences {
    concurrency: number;
    delegation: "auto" | "required" | "lead-only";
    memberInput: boolean;
    filePolicy: "auto" | "files" | "git";
    disabledCandidates: string[];
}
export interface ExportedGrant {
    scope: string;
    fingerprint: string;
    grantedAt: string;
}
export interface ExportedConfig {
    id: string;
    product: string;
    executable: string;
    argv?: string[];
    profile: string | null;
    version: string | null;
    requestedModel: string | null;
    identityHash?: string | null;
    grant?: ExportedGrant | null;
}
export interface ExportedPreferences {
    projectId: string;
    preferences: ProjectPreferences;
    configs: ExportedConfig[];
}
export interface RestoredPreferences extends ProjectPreferences {
    sourceProjectId: string;
    /** 明确列出未随偏好导入的本机材料。 */
    discarded: string[];
}
export type BindingStatus = "bound" | "needs-review" | "missing" | "disabled";
export type BindingAuthorization = "none" | "requires-new-grant";
export interface Binding {
    exportedConfigId: string;
    candidateId: string | null;
    product: string;
    status: BindingStatus;
    reasons: string[];
    authorization: BindingAuthorization;
    version: string | null;
}
/** 只恢复项目偏好；授权、凭据和机器路径被明确丢弃。 */
export declare function restorePreferences(exported: ExportedPreferences): RestoredPreferences;
export declare function rebind(exported: ExportedPreferences, candidates: Candidate[]): Binding[];
