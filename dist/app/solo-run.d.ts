/**
 * 单会话运行（T14 → 首条任务闭环）。
 *
 * 按用户选定的 Agent 启动一次真实会话：复制尝试副本、套用写围栏、
 * 发送节点指令，把事件归并成同屏条目，权限请求交给管理区决定。
 *
 * 只做一件事：让用户看到“任务真的在某个 Agent 里跑起来”。产物交付
 * 仍走 T19/T21，本模块不直接改用户目录。
 */
import type { LaunchConfig, RequestRef, RuntimePort } from "../core/contracts.js";
import { type ViewState } from "../ui/transcript.js";
export interface SelectedAgent {
    candidateId: string;
    product: string;
    executable: string;
    argv: string[];
    transport: "acp" | "app-server" | "command";
    version: string | null;
    profile: string;
    identityHash: string;
    selectedAt: string;
    /** 用户指定的模型；为空时沿用工具默认。 */
    requestedModel?: string | null;
}
export interface SoloPending {
    request: RequestRef;
    text: string;
    command: string | null;
}
export interface SoloRunOptions {
    root: string;
    runRoot: string;
    agent: SelectedAgent;
    instruction: string;
    goal: string;
    nodeId: string;
    role: string;
    /** 节点可写的相对范围；缺省为整棵工作副本。 */
    writeScopes?: string[];
    /** 节点可读的相对范围；缺省为整棵工作副本。 */
    readScopes?: string[];
    /** 从上一轮尚未写回的交付里带入基线的文件。 */
    seedFiles?: Array<{
        relativePath: string;
        sourcePath: string;
    }>;
    /** 用户对该权限请求的决定；由 CLI 从决定文件读出。 */
    decide: (pending: SoloPending) => Promise<"approve" | "deny">;
    onPending?: (pending: SoloPending[]) => void | Promise<void>;
    onView?: (view: ViewState) => void;
    /** 事件流里等不到下一件事时的上限。 */
    timeoutMs?: number;
    portFactory?: (config: LaunchConfig) => RuntimePort;
}
export interface SoloRunResult {
    status: "completed" | "failed" | "blocked";
    reason?: string;
    finalText: string;
    entries: number;
    pending: SoloPending[];
    denials: number;
    workspace: string;
    /** 越出节点写范围的文件（相对路径）。 */
    scopeViolations: string[];
    view: ViewState;
    /** 本尝试实际写入的围栏规则，交付回执据此标注边界来源。 */
    fenceEvidence: string[];
}
export declare function runSoloAgent(options: SoloRunOptions): Promise<SoloRunResult>;
/** 把同屏视图渲染成文本行，供 CLI 输出。 */
export declare function renderSoloView(view: ViewState, size?: {
    columns: number;
    rows: number;
}): string[];
/** 追加一条许可决定；每次 `run decide` 只对应一次请求。 */
export declare function appendSoloDecision(file: string, decision: "approve" | "deny"): Promise<string>;
/**
 * 取一次许可决定。
 *
 * 每批准一次只消费一条：同一次运行里的第二个权限请求必须再经用户决定，
 * 不能沿用上一次的答案。决定以队列形式记录在决定文件里。
 */
export declare function waitForSoloDecision(file: string, timeoutMs: number): Promise<"approve" | "deny">;
/** 把视图快照写入运行目录，供 `run watch` 重开。 */
export declare function saveSoloView(runRoot: string, view: ViewState): Promise<void>;
