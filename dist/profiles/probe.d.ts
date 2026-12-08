/**
 * 启动配置的能力评估（T03）。
 *
 * 能力按配置、版本与 profile 归属。帮助/元数据/夹具证据不能授予真实
 * 能力；只有握手与现场回合可以。写入能力另需父子进程实测的作用域证明。
 */
import { type CapabilityName, type CapabilitySet, type CapabilityState, type LaunchConfig, type ScopeProof } from "../core/contracts.js";
export type ProbeSource = "metadata" | "help" | "handshake" | "live" | "fixture";
export interface CapabilityClaim {
    state: CapabilityState;
    detail?: string;
}
export interface ProbeEvidence {
    configId: string;
    source: ProbeSource;
    version: string | null;
    profile: string | null;
    checkedAt: string;
    capabilities: Partial<Record<CapabilityName, CapabilityClaim>>;
    /** 本回合实际报告的模型；未报告时保持 null，不猜测。 */
    reportedModel?: string | null;
    /** 被探测的实际文件指纹；缺失时不沿用旧配置的能力。 */
    identityHash?: string | null;
    scope?: ScopeProof | null;
}
export interface ConfigAssessment extends CapabilitySet {
    configId: string;
    source: ProbeSource;
    requestedModel: string | null;
    reportedModel: string | null;
    reportedModelLabel: string;
}
export declare const REPORTED_MODEL_MISSING = "\u6A21\u578B\u672A\u62A5\u544A";
export declare function assess(config: LaunchConfig, evidence: ProbeEvidence): ConfigAssessment;
