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
    /** 真实项目标识；缺省保留独立场景使用的固定值。 */
    projectId?: string;
    /** 真实运行标识；缺省取运行目录名（单会话运行时它就是真实 runId）。 */
    runId?: string;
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
    /**
     * 外部中止。
     *
     * 用户按"停止"时，`attempt.stop` 通过它让这次尝试尽快收尾：循环不再等
     * 下一件事，`finally` 里的 `port.stop` 关掉会话。中止不是失败——结果状态
     * 是 `stopped`，界面据此显示"已停止"而不是"失败"。
     */
    abort?: AbortSignal;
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
 * 记录一条按请求寻址的许可决定。
 *
 * 与 `appendSoloDecision` 的区别：那条决定认的是"下一次请求"，这条认的是
 * "这一条请求"。同一条请求重复决定时后者覆盖前者——用户改主意应当生效，
 * 而队列形式会让两个答案都留在队里。
 */
export declare function recordSoloPermit(file: string, key: string, decision: "approve" | "deny"): Promise<string>;
/** 记录一条按请求寻址的澄清答案。 */
export declare function recordSoloAnswer(file: string, key: string, text: string): Promise<string>;
/**
 * 取走某条请求的答案（许可或澄清），取走后从文件里删除。
 *
 * 删除是"消费"：同一条请求只会被执行一次，答案留在文件里会让重启后的
 * 同一个请求被自动放行。
 *
 * 没有这条请求自己的答案时，回退到队列——`run decide <runId> approve` 这个
 * 命令行形式没法指明是哪一条请求，只能按到达顺序发放。回退是为了让旧命令
 * 仍然可用；能指明请求的调用方（服务层）一律按键写入，不会走到这里。
 */
export declare function takeSoloDecision(file: string, key: string): Promise<"approve" | "deny" | string | undefined>;
/**
 * 等某一条请求的答案。
 *
 * `key` 为空时退化为队列形式（单成员运行的旧路径，T14 直接调用的也是它）。
 *
 * 给出 `key` 时优先只认这条请求自己的答案。**没有自己的答案时会回退到
 * 队列**——因为 `run decide <runId> approve` 这个命令行形式没法指明是哪一条
 * 请求，只能按到达顺序发放；不回退会让命令行批准在多成员运行时永远超时。
 *
 * 回退的代价必须说清：队列里的决定没有"给谁"的信息，所以当**多条**请求
 * 同时在等、而用户只写了队列决定时，谁先轮到谁拿走，这与"用户批准了某一条"
 * 的意图可能不一致。能指明请求的调用方（服务层、IPC）一律按键写入，不会
 * 走到回退；回退只为兼容旧命令而存在。
 *
 * 同一条队列决定不会被发放两次：读-改-写在 `withDecisionLock` 里串行。
 */
export declare function waitForSoloDecision(file: string, timeoutMs: number, key?: string): Promise<"approve" | "deny">;
/** 把视图快照写入运行目录，供 `run watch` 重开。 */
export declare function saveSoloView(runRoot: string, view: ViewState): Promise<void>;
