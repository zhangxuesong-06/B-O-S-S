/**
 * 前后端契约的前端侧（前后端架构 Task 1 / Task 6）。
 *
 * 后端是运行状态的唯一写入方；前端只做两件事：读取快照、按序接收事件，
 * 以及提交带完整路由与 RequestRef 的命令。这里定义前端消费的数据形状，
 * 不依赖后端实现文件。正式后端落地后由 `src/backend/contracts.ts` 接管，
 * 本文件是前端唯一的契约入口，换接时只改这里的导入。
 */
import type { RequestRef, Route } from "../core/contracts.js";
/** 契约版本；后端与前端不一致时客户端必须拒绝连接。 */
export declare const FRONTEND_CONTRACT_VERSION = 1;
/** 窗格的数据来源（Task 8）。 */
export type PaneSource = "structured" | "result-only" | "terminal";
/** 窗格的连接状态：未连接、只读观察、用户已接管。 */
export type PaneAttach = "detached" | "observing" | "taken-over";
/** 前端在该窗格上被允许的动作；未列出的动作一律不产生命令。 */
export type FrontendCapability = "observe" | "approve" | "answer" | "stop" | "revoke" | "retry" | "send" | "takeover";
export type PaneStatus = "running" | "waiting" | "awaiting_user" | "awaiting_permission" | "done"
/** 尝试失败：界面必须能与成功区分，不得折叠成 done 或 running。 */
 | "failed"
/** 尝试被宿主或权限边界挡住：不是成员失败，但也没有完成。 */
 | "blocked";
export type EntryKind = "message" | "tool" | "result" | "summary" | "heartbeat" | "denial";
export interface PaneEntry {
    id: string;
    kind: EntryKind;
    text: string;
    time: string;
    source: string;
    progress: boolean;
}
export interface PendingApproval {
    ref: RequestRef;
    title: string;
    command?: string | null;
    scope?: string | null;
}
/** 终端屏幕缓冲：只存后端宿主给出的单元，不做结构化推断。 */
export interface ScreenBuffer {
    columns: number;
    rows: number;
    lines: string[];
    alternateScreen: boolean;
}
export interface PaneSnapshot {
    paneId: string;
    runId: string;
    nodeId: string;
    attemptId: string;
    sessionId: string;
    agentId: string;
    role: string;
    product: string;
    source: PaneSource;
    status: PaneStatus;
    attach: PaneAttach;
    capabilities: FrontendCapability[];
    inputEnabled: boolean;
    entries: PaneEntry[];
    pendingApprovals: PendingApproval[];
    lastProgressAt: string | null;
    screen: ScreenBuffer | null;
    /** 无法解析的终端提示：只显示人工接管状态，不合成 RequestRef。 */
    manualTakeover: boolean;
    /** 当前持有接管租约的操作者；没有租约时为 null。 */
    operator: string | null;
}
export interface AgentRef {
    agentId: string;
    product: string;
    version: string | null;
    model: string | null;
    executable: string;
    argv?: string[];
    transport?: string;
    profile?: string;
    identityHash?: string;
    selectedAt?: string;
}
export interface RunHeader {
    runId: string;
    graphId: string;
    revision: number;
    status: string;
    workspace: string;
    lead: {
        agentId: string;
        product: string;
        model: string | null;
    } | null;
    member: {
        agentId: string;
        product: string;
        model: string | null;
    } | null;
    /** 未决请求数；没有运行头部时为 null。 */
    unresolvedRequests: number | null;
    /** live：单成员真实会话；team：多成员团队运行；synthetic：未启动真实会话。 */
    mode: "live" | "synthetic" | "team";
    reason?: string | null;
    /** 同屏视图文件的路径；只供 `run watch` 兼容读取。 */
    viewPath?: string | null;
    createdAt?: string;
    daemonInstanceId?: string;
    /** 宿主组合后执行的验收命令与退出码。 */
    verification?: {
        command: string | null;
        exitCode: number | null;
        stdout: string;
        stderr: string;
        attempts: number;
    } | null;
    /** 团队运行的结果记录（T23 证据）；前端只展示，不解释。 */
    team?: Record<string, unknown> | null;
}
export interface IssueSnapshot {
    code: string;
    severity: "error" | "warning";
    message: string;
    nodeId?: string;
    path?: string;
}
/** run.started 事件携带的启动信息。 */
export interface StartedRun {
    runId: string;
    graphId?: string;
    revision?: number;
    status: string;
    pendingRequests: Array<{
        request: RequestRef;
        text: string;
        command: string | null;
    }>;
    createdAt?: string;
}
export interface GraphNodeSnapshot {
    nodeId: string;
    title: string;
    role: string;
    readScopes: string[];
    writeScopes: string[];
}
export interface GraphSnapshot {
    graphId: string;
    revision: number;
    objective: string;
    state: string;
    hash: string | null;
    workspace?: {
        root: string;
        mode: string;
    };
    nodes: GraphNodeSnapshot[];
    edges: Array<{
        from: string;
        to: string;
        kind: "depends_on" | "provides";
    }>;
    /**
     * 草稿阶段就已确定、确认时要用户拍板的事。
     * 与冻结契约一致：**必填数组**——空数组 = 没有；缺字段 = 生产者漏了，校验会拒。
     */
    blockers: IssueSnapshot[];
    /** 后端对整张图的校验结果；同样必填（`task validate` 读它）。 */
    issues: IssueSnapshot[];
}
export interface NodeSnapshot {
    nodeId: string;
    title: string;
    role: string;
    status: string;
    dependsOn: string[];
    attemptIds: string[];
    artifactIds: string[];
    paneIds: string[];
    writeScopes: string[];
    readScopes: string[];
}
export interface RequestSnapshot {
    request: RequestRef;
    /** 归属的窗格；Lead 转发或仅结果运行里的请求不属于任何窗格，为 null。 */
    paneId: string | null;
    kind: "ask" | "permit";
    text: string;
    command: string | null;
    scope: string | null;
    status: "pending" | "decided" | "expired";
}
export interface ArtifactSnapshot {
    artifactId: string;
    nodeId: string;
    attemptId: string;
    path: string;
    sha256: string;
    verified: boolean;
}
export interface DeliverySnapshot {
    status: string;
    pending: number;
    deletions: number;
    detail?: string;
    /** 交付预览文件的位置；只用于显示。 */
    previewPath?: string | null;
    applied?: number;
    items: Array<{
        path: string;
        status: string;
        mode?: string;
    }>;
}
export interface ProjectSettingsSnapshot {
    filePolicy: string;
    delegation: string;
    memberInput: boolean;
    concurrency: number;
}
/** 后端给出的当前状态；前端不直接读数据库或进程管道。 */
export interface BackendSnapshot {
    contractVersion: number;
    /** 快照修订号；重载后必须增大。 */
    revision: number;
    /** 快照已包含的最后事件序号；订阅从 afterSeq = lastSeq 开始。 */
    lastSeq: number;
    project: {
        projectId: string;
        root: string;
        dataDir: string;
        daemonInstanceId?: string;
        /** 本机后台实例数；单实例为 1。 */
        daemonCount?: number;
        settings?: ProjectSettingsSnapshot;
        graphCount?: number;
        runCount?: number;
        latestRunId?: string | null;
    };
    agents: {
        member: AgentRef | null;
        lead: AgentRef | null;
    };
    graph: GraphSnapshot | null;
    run: RunHeader | null;
    nodes: NodeSnapshot[];
    panes: PaneSnapshot[];
    requests: RequestSnapshot[];
    artifacts: ArtifactSnapshot[];
    delivery: DeliverySnapshot | null;
    /** stops 为 null 表示后端没有记录停止次数，前端不得显示为 0。 */
    audit: {
        denials: number;
        decisions: number;
        stops: number | null;
    };
}
export interface SnapshotQuery {
    /** 只看某一次运行；不填时取最近一次运行。 */
    runId?: string;
    /** 只看某一张任务图；不填时取当前运行或最近一张图。 */
    graphId?: string;
}
export type EventSource = PaneSource | "backend";
/** 有序事件：项目内单调 seq，重复 eventId 必须去重。 */
export interface BackendEvent {
    eventId: string;
    seq: number;
    time: string;
    origin: string;
    source: EventSource;
    kind: string;
    payload: Record<string, unknown>;
}
export type TaskTemplate = "single-edit" | "literature" | "change-and-verify";
/**
 * 副作用命令的路由：每个都带运行、节点、尝试与窗格归属。
 * `nodeId` 是任务图节点标识（与快照的 `NodeSnapshot.nodeId` 一致）。
 */
export interface AttemptRoute {
    runId: string;
    nodeId: string;
    attemptId: string;
    paneId: string;
}
/**
 * 前端命令（内部扁平形状）。决定类命令必须带完整 RequestRef，副作用命令
 * 必须带完整路由，由后端重新校验；前端不能靠改本地快照绕过。
 *
 * `commandId` 由客户端在发送前生成；`projectId` 取自已打开的快照。两者在
 * 传输边界被封装进 `CommandEnvelope`，参数放进 `payload`。
 */
export type BackendCommand = {
    type: "project.open";
    root: string;
    commandId?: string;
} | {
    type: "agent.refresh";
    commandId?: string;
} | {
    type: "agent.models";
    candidateId: string;
    commandId?: string;
} | {
    type: "agent.select";
    candidateId: string;
    model: string | null;
    role: "member" | "lead";
    commandId?: string;
} | {
    type: "agent.add";
    executable: string;
    product: string | null;
    model: string | null;
    role: "member" | "lead";
    commandId?: string;
} | {
    type: "preferences.export";
    out: string;
    commandId?: string;
} | {
    type: "preferences.import";
    file: string;
    commandId?: string;
} | {
    type: "workspace.init";
    root: string;
    branch: string;
    include: string[];
    approve: boolean;
    commandId?: string;
} | {
    type: "release.audit";
    acceptance: string;
    zip: string | null;
    out: string | null;
    commandId?: string;
} | {
    type: "task.create";
    template: TaskTemplate;
    goal: string;
    commandId?: string;
} | {
    type: "task.confirm";
    graphId: string;
    revision: number;
    commandId?: string;
} | {
    type: "run.start";
    graphId: string;
    baseFrom: string | null;
    /**
     * 前端在本进程内逐个决定：后端收到决定命令之前不启动自己的等待计时，
     * 避免交互式审批被后端的短超时打断。跨进程决定不需要这个标记。
     */
    awaitDecisions?: boolean;
    commandId?: string;
} | {
    type: "run.pause" | "run.resume" | "run.cancel";
    runId: string;
    commandId?: string;
} | {
    type: "request.approve" | "request.deny";
    runId: string;
    request: RequestRef;
    commandId?: string;
} | {
    type: "request.answer";
    runId: string;
    request: RequestRef;
    text: string;
    commandId?: string;
} | ({
    type: "attempt.stop" | "attempt.retry" | "member.revoke";
} & AttemptRoute & {
    commandId?: string;
}) | ({
    type: "member.input.enable";
} & AttemptRoute & {
    enabled: boolean;
    commandId?: string;
}) | ({
    type: "member.send";
} & AttemptRoute & {
    text: string;
    commandId?: string;
}) | {
    type: "terminal.attach" | "terminal.detach";
    runId: string;
    paneId: string;
    commandId?: string;
} | {
    type: "terminal.takeover" | "terminal.release";
    runId: string;
    paneId: string;
    operator: string;
    commandId?: string;
} | {
    type: "terminal.input";
    runId: string;
    paneId: string;
    operator: string;
    data: string;
    commandId?: string;
} | {
    type: "terminal.resize";
    runId: string;
    paneId: string;
    columns: number;
    rows: number;
    commandId?: string;
} | {
    type: "delivery.approve";
    runId: string;
    selectedPaths?: string[];
    commandId?: string;
} | {
    type: "delivery.reject";
    runId: string;
    commandId?: string;
};
export type CommandStatus = "accepted" | "completed" | "rejected" | "failed" | "unknown";
/** 命令回执：前端据此显示结果，不自行推断成功。 */
export interface CommandReceipt {
    commandId: string;
    type: string;
    acceptedAt: string;
    completedAt: string | null;
    status: CommandStatus;
    detail: string | null;
    /** 拒绝或失败时的稳定错误码；前端只显示，不自行解释。 */
    code?: string | null;
    result?: Record<string, unknown>;
}
/**
 * 传输边界上的命令信封。后端要求每条命令带必填的 `commandId`，并按命令类型
 * 把参数放在 `payload` 里。前端内部继续用扁平的 `BackendCommand`，由客户端
 * 在发送前封装。
 *
 * `projectId` 取自已打开的快照。**未绑定项目时省略这个键**（`project.open` /
 * `agent.refresh` 在绑定之前发出）：后端把"缺失"读作"尚未绑定项目"，空字符串
 * 则是非法值——它看起来像一个真实标识，日志与审计里无法与"没有项目"区分。
 * 其余命令仍然必填，后端在项目未绑定时拒绝。
 *
 * `expectedRevision` 当前不发：命令各自在 payload 里带图修订号。
 */
export interface CommandEnvelope {
    commandId: string;
    type: BackendCommand["type"];
    /** 已绑定项目时必填；未绑定时省略（不要写空字符串）。 */
    projectId?: string;
    payload: Record<string, unknown>;
}
/** 传输无关的前端传输接口；进程内桥接与未来的本地 IPC 都实现它。 */
export interface BackendTransport {
    snapshot(query?: SnapshotQuery): Promise<BackendSnapshot>;
    subscribe(afterSeq: number, runId?: string): AsyncIterable<BackendEvent>;
    /**
     * 提交命令。约定：命令执行期间发布的事件先于回执送达订阅者，
     * 前端据此把“已启动”与“已结束”按顺序呈现。
     */
    execute(envelope: CommandEnvelope): Promise<CommandReceipt>;
    /** 能否为该运行提供跨进程事件流；不能时前端退回 view.json 轮询。 */
    streams?(runId?: string): boolean;
    close(): void;
}
/** 路由完整性：缺任何一段都不允许产生副作用命令。 */
export declare function isCompleteRoute(route: Partial<Route> | null | undefined): route is Route;
export declare function isCompleteRequestRef(value: unknown): value is RequestRef;
/**
 * 命令出口校验：路由或 RequestRef 不完整的命令在离开前端之前就拦下。
 * 通过之后仍由后端按项目权限、运行状态与连接代次重新复核。
 */
export declare function assertCommandRoutable(command: BackendCommand): void;
export interface ContractProblem {
    path: string;
    detail: string;
}
/**
 * 快照校验：返回全部问题而不是抛错，前端据此拒绝不可信的数据。
 * 校验只看结构与归属，不解释内容。
 */
export declare function validateSnapshot(value: unknown): ContractProblem[];
export declare function validateEvent(value: unknown): ContractProblem[];
export declare function isKnownEventKind(kind: string): boolean;
