/**
 * 当前 CLI 的前端外壳（前后端架构 Task 6）。
 *
 * 这里是"第一个客户端"：它只通过 `FrontendClient` 读快照、收事件、发命令，
 * 再把结果投影成现有 CLI 的输出形状。命令编排（建任务、确认、启动、交付）
 * 不在这里做决定——由后端命令的回执给出结果。
 */
import type { RequestRef } from "../core/contracts.js";
import type { BackendCommand, BackendSnapshot, CommandReceipt } from "./contracts.js";
import type { FrontendClient } from "./client.js";
/** 歧义时列给用户的候选；形状与后端 `ERR_REQUEST_AMBIGUOUS` 回执一致。 */
export interface RequestCandidate {
    requestKey: string;
    kind: "ask" | "permit";
    text: string;
    command: string | null;
}
export type PickedRequest = {
    ok: true;
    request: RequestRef;
    text: string;
    command: string | null;
} | {
    ok: false;
    candidates: RequestCandidate[];
};
/**
 * 从快照里挑出这次决定要作用于的那条待办请求。
 *
 * 消歧规则（与后端一致）：
 * - 只看该运行、该 `kind`、仍待决的请求；`kind` 是区分维度，所以
 *   "1 条 permit + 1 条 ask" 不算歧义；
 * - 恰好一条：取它；
 * - 多条：**拒绝**并列出候选——静默取第一条会让用户以为在批准 A、实际批准 B。
 *
 * 候选顺序按快照 `requests[]`，与后端歧义回执的 `candidates` 一致；不经
 * `listApprovals`（那是窗格在前、未归属在后，顺序不同）。
 */
export declare function pickPendingRequest(snapshot: BackendSnapshot, runId: string, kind: "ask" | "permit"): PickedRequest;
/** `run watch` 等旧命令沿用的运行记录形状。 */
export interface LegacyPendingRequest {
    request: RequestRef;
    text: string;
    command: string | null;
}
export interface LegacyWatch {
    runId: string;
    graphId: string;
    revision: number;
    status: string;
    reason?: string;
    mode?: "live" | "synthetic" | "team";
    pendingRequests: LegacyPendingRequest[];
    view?: {
        lines: string[];
        panes: number;
    };
    delivery?: {
        pending: number;
        deletions: number;
        status: string;
        detail?: string;
    };
    daemonCount: number;
    daemonInstanceId?: string;
    /** 多节点运行的宿主验收记录；前端只展示。 */
    verification?: {
        command: string | null;
        exitCode: number | null;
        stdout: string;
        stderr: string;
        attempts: number;
    };
    /** 团队运行的结果记录；前端只展示，不解释。 */
    team?: Record<string, unknown>;
}
/** 起始行：后端启动事件给出的运行信息；字段缺失时按空值显示，不编造。 */
export interface StartedRunLine {
    runId: string;
    graphId?: string;
    revision?: number;
    status: string;
    pendingRequests: LegacyPendingRequest[];
    createdAt?: string;
}
export interface StartRunOutcome {
    runId: string;
    graphId?: string;
    revision?: number;
    status: string;
    reason?: string;
    pendingRequests: LegacyPendingRequest[];
    daemonCount?: number;
    result?: Record<string, unknown>;
}
/**
 * 启动一次运行。
 *
 * - 完成回执：起始行取自命令期间收到的 `run.started` 事件（回执里的运行
 *   已是结束状态），结束状态取回执。
 * - 接受回执：后端稍后给出结果；等到这次启动的运行结束为止。
 * - 拒绝、失败或未知：不产生起始行，直接报错。
 *
 * 同一次调用只报告它自己这次启动的运行：等待期间别的运行结束不算。
 */
export declare function startRun(client: FrontendClient, command: BackendCommand & {
    type: "run.start";
}, onStarted: (run: StartedRunLine) => void | Promise<void>, timeoutMs?: number): Promise<StartRunOutcome>;
/** 把后端快照投影成 `run watch` 的旧形状。 */
export declare function legacyWatch(snapshot: BackendSnapshot): LegacyWatch;
export type Prompt = (question: string, fallback: string) => Promise<string>;
export interface DecisionPrompter {
    /** 把当前管理区里还没问过的请求逐个问一遍。 */
    drain(): Promise<void>;
    /** 本进程内逐个决定：后端在收到决定命令之前不启动自己的等待计时。 */
    readonly awaitDecisions: boolean;
}
/**
 * 交互式决定提示：每个待决请求只问一次。
 *
 * 提问前先在本地确认这个请求确实能产生决定命令（种类、能力、完整路由）；
 * 问不出命令的请求不打扰用户。`autoApprove` 时批准与回答都自动给出。
 */
export declare function createDecisionPrompter(client: FrontendClient, prompt: Prompt, autoApprove?: boolean): DecisionPrompter;
/** 交付决定：只问一次，交给后端命令写回。`autoApprove` 时不提问。 */
export declare function decideDelivery(client: FrontendClient, runId: string, prompt: Prompt, autoApprove?: boolean): Promise<CommandReceipt | null>;
