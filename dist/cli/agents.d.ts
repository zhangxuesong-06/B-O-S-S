/**
 * Agent 发现与选择（T02/T03/T14 的实现入口）。
 *
 * 只读发现：列出本机真实入口、版本与状态；不探测能力、不执行产品。
 * 用户显式选择后写入项目状态，后续 `task run` 用它启动真实会话。
 */
import type { Candidate } from "../core/contracts.js";
import type { SelectedAgent } from "../app/solo-run.js";
import type { ProjectState } from "./settings.js";
export interface AgentSummary {
    candidateId: string;
    product: string;
    entry: string | null;
    version: string | null;
    entryState: Candidate["entryState"];
    kind: Candidate["kind"];
    /** 能否直接作为会话启动；不可用时给出原因。 */
    launchable: boolean;
    reason?: string;
}
/** 产品到启动方式的映射；未知产品只支持一次性命令。 */
export declare function launchFor(candidate: Candidate): {
    argv: string[];
    transport: "acp" | "app-server" | "command";
} | null;
export declare function summarize(candidate: Candidate): AgentSummary;
/** 现场发现；返回可显示的全部候选。 */
export declare function discoverAgents(): Promise<Candidate[]>;
export interface AgentListResult {
    agents: AgentSummary[];
    candidates: number;
}
export declare function listAgents(options?: {
    /** 测试注入候选，避免每次跑 PowerShell 发现。 */
    candidates?: Candidate[];
}): Promise<AgentListResult>;
export declare function selectAgent(state: ProjectState, candidateId: string, options?: {
    candidates?: Candidate[];
    model?: string | null;
    role?: "member" | "lead";
}): Promise<SelectedAgent>;
export declare function agentLabel(agent: SelectedAgent | null | undefined): string;
