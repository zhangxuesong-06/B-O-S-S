/** 项目设置与持久状态（T14）。 */
import type { TaskGraph } from "../planning/graph.js";
import type { ProjectSettings } from "../ui/settings.js";
import type { RequestRef } from "../core/contracts.js";
import type { SelectedAgent } from "../app/solo-run.js";
export interface ProjectRunState {
    runId: string;
    graphId: string;
    revision: number;
    status: "running" | "awaiting_user" | "completed" | "failed" | "blocked";
    /** 失败或阻塞原因，供 run watch 重开后显示。 */
    reason?: string;
    pendingRequests: Array<{
        request: RequestRef;
        text: string;
        command?: string | null;
    }>;
    createdAt: string;
    /** 同屏视图快照的路径；`run watch` 据此重开。 */
    viewPath?: string;
    /** 真实会话的来源，用于区分合成与现场。 */
    mode?: "live" | "synthetic";
    /** 本次运行的交付状态；没有产物时为空。 */
    delivery?: {
        previewPath: string;
        pending: number;
        deletions: number;
        status: "pending" | "applied" | "denied" | "conflict" | "blocked";
        applied?: number;
        detail?: string;
    };
    /** 本次尝试实际生效的围栏证据，交付回执据此标注来源。 */
    fenceEvidence?: string[];
    /** 宿主组合后执行的验收命令与退出码（多节点运行）。 */
    verification?: {
        command: string | null;
        exitCode: number | null;
        stdout: string;
        stderr: string;
        attempts: number;
    };
    /** 本轮基线来自哪一次运行（后续交付需先写回前置）。 */
    baseFrom?: string;
    /** 依赖的前置交付路径。 */
    prerequisites?: string[];
}
export interface ProjectState {
    version: 1;
    projectId: string;
    root: string;
    dataDir: string;
    settings: ProjectSettings;
    /** 用户为本项目选定的成员 Agent；未选时为 null。 */
    agent?: SelectedAgent | null;
    /** 只读 Lead（DSH）；多节点运行时使用。 */
    leadAgent?: SelectedAgent | null;
    daemon: {
        instanceId: string;
        createdAt: string;
    };
    graphs: Record<string, TaskGraph>;
    runs: Record<string, ProjectRunState>;
}
export declare function dataDirFor(root: string): string;
export declare function projectIdFor(root: string): string;
export declare function rememberWorkspace(root: string): Promise<void>;
export declare function lastWorkspace(): Promise<string | null>;
export declare function loadProjectState(root: string, dataDir?: string): Promise<ProjectState>;
/**
 * 写项目状态。
 *
 * 先写临时文件再改名：改名在同一分区上是原子的，读者要么看到旧文件、要么
 * 看到新文件，不会读到半截 JSON。后台运行与命令会并发写这个文件，非原子
 * 写会让 `loadProjectState` 偶尔解析失败——而它的 catch 分支会退回空状态，
 * 也就是**整个项目的图和运行凭空消失**。
 */
export declare function saveProjectState(state: ProjectState): Promise<void>;
export declare function ensureDaemon(state: ProjectState): Promise<{
    instanceId: string;
    created: boolean;
    count: 1;
}>;
