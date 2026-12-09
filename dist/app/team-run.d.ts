/**
 * 真实团队运行（T12/T23）。
 *
 * A 通过宿主 MCP `ask_user` 发出澄清，B 通过 ACP 原生许可申请执行；
 * Lead 只负责把两项转问给用户。用户决定由调用方提供的 `decide` 入口
 * 产生，本模块不替用户批准、也不在解析失败时默认放行。
 */
import type { RequestRef } from "../core/contracts.js";
import { type LiveBudget, type LiveProfile } from "./live-budget.js";
export interface TeamRunPending {
    ask: {
        ref: RequestRef;
        question: string;
    };
    permit: {
        ref: RequestRef;
        command: string;
        scope: string;
    };
}
export interface TeamRunDecisions {
    permit: "approve" | "deny";
    answer: string;
    source: string;
}
export interface TeamRunOptions {
    profiles: LiveProfile[];
    budget: LiveBudget;
    cwd: string;
    /** 真实项目与运行标识；缺省保留独立场景使用的固定值。 */
    projectId?: string;
    runId?: string;
    /** 尝试副本的源目录；缺省用 cwd。 */
    sourceRoot?: string;
    /** 源码快照的排除根（数据目录、运行目录等）。 */
    excludeRoots?: string[];
    /** 尝试副本的源目录；缺省用 cwd。 */
    baseRoot?: string;
    /** 各尝试副本的根；缺省用 cwd/.boss-attempts。 */
    attemptRoot?: string;
    decide: (pending: TeamRunPending) => Promise<TeamRunDecisions>;
    onPending?: (pending: TeamRunPending) => void;
    timeoutMs?: number;
}
export interface TeamRunResult {
    blocked?: string;
    toolsAtLeastTwo: boolean;
    overlapObserved: boolean;
    realLeadForwardedBoth: boolean;
    matchedNativeReceipts: number;
    ordinaryTextKeptPending: boolean;
    threeNativeSessions: boolean;
    nativeSessions: string[];
    bTurnResolved: boolean;
    aTurnResolved: boolean;
    leadForwarded: boolean;
    askNative: boolean;
    askQuestion: string;
    askToolAnswer: string;
    userDecisionSource: string;
    audit: Record<string, unknown>;
    leadSources: string[];
    routerAudit: string[];
    budget: {
        opencodeUsed: number;
        opencodeRemaining: number;
        dshUsed: number;
        dshRemaining: number;
    };
}
/** 无模型 CLI/持久化回归：形状与 runLiveTeam 相同，但不启动真实进程。 */
export declare function runScriptedTeam(options: {
    /** 真实项目与运行标识；缺省保留夹具使用的固定值。 */
    projectId?: string;
    runId?: string;
    decide: (pending: TeamRunPending) => Promise<TeamRunDecisions>;
    onPending?: (pending: TeamRunPending) => void;
    timeoutMs?: number;
}): Promise<TeamRunResult>;
/** 读取配置里已有的权限规则；没有则返回空数组。 */
export declare function readPermissions(config: Record<string, unknown>): Array<Record<string, unknown>>;
/**
 * 围栏规则：OpenCode 的权限解析是“后匹配者胜”（findLast），所以这些
 * 规则必须追加在最后才能生效。
 *
 *   edit                —— write/edit/patch 工具断言的动作
 *   external_directory  —— 工作区之外的路径，必须拒绝
 *   shell               —— 命令执行；`ask` 交给逐次用户许可，
 *                          `deny` 用于写岗位的严格口径
 *   execute             —— 工具内置的 JS 执行通道；能直接读写文件，
 *                          与 shell 同级，一律拒绝
 *
 * 用户已有规则原样保留；围栏规则总是追加。用户显式 `deny` 的 `shell`
 * 不会被放宽成 `ask`。
 */
export declare function fenceRules(config: Record<string, unknown>, options?: {
    shell?: "ask" | "deny";
}): Array<Record<string, unknown>>;
/**
 * 给尝试副本里的项目级配置补围栏。
 *
 * 项目级 `opencode.json` 在全局配置之后合并，会覆盖 sanitized 全局规则；
 * 副本是本次尝试私有的，因此可以安全地追加围栏规则，既保留用户原有
 * 规则，又保证围栏最后生效。
 *
 * 写岗位用 `shell: "deny"`：shell 命令不做路径解析，`ask` 无法判断
 * 重定向目标是否越界，只有拒绝才能保证边界。
 */
export declare function fenceAttemptWorkspace(workspace: string, options?: {
    shell?: "ask" | "deny";
}): Promise<void>;
export declare function runLiveTeam(options: TeamRunOptions): Promise<TeamRunResult>;
