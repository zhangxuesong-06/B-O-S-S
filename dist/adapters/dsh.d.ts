/**
 * DeepSeek Harness 适配器（T06）。
 *
 * 按入口与实测能力给出三种视图：双向 ACP 可交互、单向 ACP 只读观察、
 * 只有 headless 时等待最终结果。没有双向证据时不生成可点击批准。
 */
import type { Candidate, LaunchConfig, RuntimePort } from "../core/contracts.js";
import { type AcpPortOptions } from "./acp.js";
export type DshTransport = "acp" | "headless";
export type DshView = "interactive" | "observe" | "result";
export interface DshObserved {
    events: boolean;
    bidirectional: boolean;
    approval: boolean;
    cancel: boolean;
    resume: boolean;
}
export interface DshEvidenceRecord {
    entry: string;
    transport: DshTransport;
    version: string | null;
    profile: string | null;
    source: string;
    observed: DshObserved;
}
export interface DshViewCapability {
    view: DshView;
    canSend: boolean;
    canApprove: boolean;
    approvalVisible: boolean;
    reasons: string[];
}
export declare function dshViewCapability(evidence: DshEvidenceRecord): DshViewCapability;
export declare function dshConfig(candidate: Candidate, profile: string): LaunchConfig;
export declare function dshPort(config: LaunchConfig, options?: AcpPortOptions): RuntimePort;
