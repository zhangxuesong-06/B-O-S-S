/**
 * 多节点任务图运行（T24 真实路径）。
 *
 * 顺序执行已确认图：分析节点用只读 Lead，实现/测试节点各用自己的尝试副本；
 * 宿主把各节点改动组合到验证副本里跑测试（成员禁用 shell，测试由宿主执行）。
 * 测试失败时把失败输出退回原实现节点重跑一次；交付仍走用户批准。
 */
import type { TaskGraph } from "../planning/graph.js";
import type { ViewState } from "../ui/transcript.js";
import type { SelectedAgent } from "./solo-run.js";
import { runSoloAgent, type SoloPending } from "./solo-run.js";
import { applySoloChanges, previewSoloChanges, type SoloPreview } from "../workspace/solo-delivery.js";
export interface GraphTeamOptions {
    root: string;
    runRoot: string;
    graph: TaskGraph;
    lead: SelectedAgent;
    member: SelectedAgent;
    decideFile: string;
    /** 真实项目与运行标识；缺省时各节点沿用运行目录名。 */
    projectId?: string;
    runId?: string;
    onPending?: (pending: SoloPending[]) => void | Promise<void>;
    onNode?: (nodeId: string, status: string) => void | Promise<void>;
    /**
     * 登记某个节点的中止控制器。
     *
     * 用户按"停止"时，`attempt.stop` 需要找到**正在跑的那一个节点**并让它
     * 收尾。节点是串行跑的，所以任一时刻最多一个控制器有效；传 null 表示
     * 该节点已结束、不必再登记。
     */
    onAbort?: (nodeId: string, controller: AbortController | null) => void;
    timeoutMs?: number;
    portFactory?: Parameters<typeof runSoloAgent>[0]["portFactory"];
    seedFiles?: Array<{
        relativePath: string;
        sourcePath: string;
    }>;
}
export interface GraphTeamNodeResult {
    nodeId: string;
    role: string;
    agent: string;
    status: string;
    reason?: string;
    finalText: string;
    changed: string[];
    workspace: string;
}
export interface GraphTeamResult {
    status: "completed" | "failed" | "blocked";
    reason?: string;
    nodes: GraphTeamNodeResult[];
    preview: SoloPreview | null;
    fenceEvidence: string[];
    /** 各节点窗格合并后的同屏视图。 */
    view: ViewState;
    verification: {
        command: string | null;
        exitCode: number | null;
        stdout: string;
        stderr: string;
        attempts: number;
    };
}
export declare function runGraphTeam(options: GraphTeamOptions): Promise<GraphTeamResult>;
export { previewSoloChanges, applySoloChanges };
