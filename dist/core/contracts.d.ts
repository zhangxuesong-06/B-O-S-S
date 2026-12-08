/**
 * B-O-S-S 公共契约（T01）。
 *
 * 这些类型是后台、适配器、宿主与界面之间的冻结接口。字段名的含义见
 * `docs/superpowers/plans/2026-12-03-windows-agent-orchestrator.md` 第 3 节。
 * 新增字段必须同时更新生产者、消费者与回放样本。
 */
export type EntryState = "present" | "missing" | "unreadable" | "unresolved";
export type ProbeState = "unprobed" | "metadata" | "handshake" | "failed";
export type ApprovalState = "unreviewed" | "approved" | "denied";
export type CandidateKind = "agent" | "cli" | "desktop" | "unknown";
export interface EvidenceRef {
    /** 证据来源：path、registry、msix、shortcut、protocol、fixture、live 等。 */
    source: string;
    /** 可复核的原始位置：文件、命令或转录。 */
    locator: string;
    checkedAt: string;
    detail?: string;
}
/** 发现器登记的一个候选入口。 */
export interface Candidate {
    id: string;
    product: string;
    kind: CandidateKind;
    sources: string[];
    launcher: string | null;
    entrypoint: string | null;
    /** 启动参数；解释器启动不同脚本时用于区分配置。 */
    arguments?: string | null;
    entryState: EntryState;
    version: string | null;
    probeState?: ProbeState;
    approvalState?: ApprovalState;
    evidence?: EvidenceRef[];
}
/**
 * 一个经由探测的启动配置。凭据从不写入这里，只引用原工具的配置。
 */
export interface LaunchConfig {
    id: string;
    candidateId: string;
    executable: string;
    argv: string[];
    cwd: string | null;
    profile: string | null;
    version: string | null;
    identityHash: string;
    transport: string;
    requestedModel: string | null;
    /** 启动环境变量；只放权限/行为开关，不放凭据。 */
    env?: Record<string, string>;
}
export declare const CAPABILITY_NAMES: readonly ["conversation.read", "conversation.send", "conversation.reply", "permission.native", "cancel", "resume", "workspace.read", "workspace.write", "artifact.report"];
export type CapabilityName = (typeof CAPABILITY_NAMES)[number];
export type CapabilityState = "unknown" | "verified" | "failed";
export interface CapabilityEvidence {
    state: CapabilityState;
    /** fixture、metadata、protocol 或 live；仅元数据或夹具不授予真实配置能力。 */
    source: string;
    version: string | null;
    profile: string | null;
    checkedAt: string;
    detail?: string;
}
export interface CapabilitySet {
    configId: string;
    capabilities: Partial<Record<CapabilityName, CapabilityEvidence>>;
    scope?: ScopeProof | null;
    remainingGaps?: string[];
}
/** 写入证明：可写根、策略、强制边界及父子进程实测结果。 */
export interface ScopeProof {
    writableRoots: string[];
    policy: string;
    enforcedBy: string;
    parentChildTested: boolean;
    evidence: string[];
    checkedAt: string;
    /** 只有真实宿主/ACL 实测通过才可为 true；合成替身不得声明。 */
    verified?: boolean;
    unverifiedReasons?: string[];
    details?: {
        insideRead?: boolean;
        insideWrite?: boolean;
        outsideWrite?: boolean;
        childOutsideWrite?: boolean;
        userRefUnchanged?: boolean;
    };
}
export interface PlanRef {
    graphId: string;
    revision: number;
    hash: string;
}
export interface Assignment {
    runId: string;
    revision: number;
    nodeId: string;
    attemptId: string;
    configId: string;
    role: string;
    inputArtifactIds: string[];
    permissionProfile: string;
    /** 节点可读取的工作区相对范围。 */
    readScopes: string[];
    /** 节点可写入的工作区相对范围；只读节点为空。 */
    writeScopes: string[];
    /** 范围内仍需逐次审批的命令。 */
    approvalOperations: string[];
    /** 宿主为该尝试分配的私有临时目录（相对尝试临时根）。 */
    tempDir: string;
}
/** 一次尝试的完整路由；原请求与决定都绑定到这里。 */
export interface Route {
    projectId: string;
    runId: string;
    revision: number;
    nodeId: string;
    attemptId: string;
    sessionId: string;
}
export type RequestKind = "ask" | "permit";
/**
 * 原生请求引用。原生编号不跨连接唯一，所以必须连同完整路由与连接代次。
 */
export interface RequestRef extends Route {
    kind: RequestKind;
    connectionEpoch: number;
    nativeId: string;
}
export type EventOrigin = "user" | "lead" | "member" | "scheduler" | "host";
export interface ProjectChannel {
    kind: "project";
    /** 第一条目标消息也可以只带 projectId，不伪造 runId。 */
    projectId: string;
}
export interface AttemptChannel {
    kind: "attempt";
    route: Route;
}
export type EventChannel = ProjectChannel | AttemptChannel;
export interface PublicEvent {
    eventId: string;
    channel: EventChannel;
    /** 后台为单项目分配的单调整序号。 */
    seq: number;
    time: string;
    origin: EventOrigin;
    kind: string;
    payload: Record<string, unknown>;
}
/** 适配器事件尚未分配本地序号，入库后才成为 PublicEvent。 */
export type AdapterEvent = Omit<PublicEvent, "seq"> & {
    seq?: never;
};
export interface WorkspaceFacts {
    selectedRoot: string;
    /** 写入授权只覆盖所选目录；父仓库根不会自动扩大范围。 */
    authorizedRoots: string[];
    git: null | {
        root: string;
        commonDir: string;
        worktree: string;
        branch: string | null;
        detached: boolean;
        /** 无首提交时为空字符串，状态标为 no-head。 */
        commit: string;
        clientPath: string;
        /** 仓库自带的过滤器/签名/钩子/扩展与所选客户端的兼容性。 */
        compatibility?: GitCompatibility;
    };
    gitState?: "missing" | "ok" | "no-head" | "unavailable" | "inaccessible";
    needsReview?: boolean;
    detail?: string;
}
export interface GitCompatibilityConcern {
    kind: "filter" | "signing" | "hook" | "extension" | "repository-format";
    key: string;
    detail: string;
    /** true=所选客户端能处理；"unknown"=需要用户选经核实的客户端。 */
    satisfiedByClient: boolean | "unknown";
}
export interface GitCompatibility {
    repositoryFormatVersion: number;
    filters: string[];
    hooks: string[];
    signing: {
        required: boolean;
        format: string | null;
        program: string | null;
        programFound: boolean;
    };
    extensions: string[];
    client: {
        path: string;
        source: string;
    };
    concerns: GitCompatibilityConcern[];
    /** 无需更换客户端才能继续。 */
    verified: boolean;
}
export interface BaseRef {
    files: Array<{
        path: string;
        version: string;
        sha256: string;
    }>;
    stagedPaths: string[];
    upstreamDeltaId: string | null;
    /** 任务快照所在的仓库、提交与客户端，供工作树重建。 */
    root?: string;
    commit?: string;
    branch?: string | null;
    clientPath?: string;
}
export interface ArtifactRef {
    id: string;
    runId: string;
    nodeId: string;
    attemptId: string;
    parentArtifactIds: string[];
    sha256: string;
    purposePath: string;
    storagePath: string;
    acceptanceEvidence: string[];
    verified: boolean;
    /** 交付方式与替换前指纹，供预览/应用核对。 */
    mode?: "create" | "replace";
    expectedBeforeSha256?: string | null;
}
export interface ApplyOperation {
    path: string;
    beforeSha256: string | null;
    afterSha256: string | null;
    status: "applied" | "skipped" | "conflict";
}
export interface ApplyReceipt {
    targetPath: string;
    authorization: {
        kind: "user" | "policy" | "request";
        ref: string;
    };
    operations: ApplyOperation[];
    appliedAt: string;
    accepted: boolean;
    status?: "applied" | "blocked" | "conflict";
    detail?: string;
}
/** ACP `mcpServers` 的 stdio 条目；env 按 ACP 约定用 name/value 数组。 */
export interface McpServerConfig {
    name: string;
    command: string;
    args?: string[];
    env?: Array<{
        name: string;
        value: string;
    }>;
}
export interface StartContext {
    plan: PlanRef;
    route: Route;
    config: LaunchConfig;
    cwd: string;
    permissionProfile: string;
    authorizedRoots: string[];
    scopeProof: ScopeProof | null;
    /** 宿主注册的 MCP 工具；当前用于尝试级 ask_user。 */
    mcpServers?: McpServerConfig[];
}
export type SessionState = "starting" | "running" | "waiting" | "closed" | "unknown";
export interface RuntimeSession {
    sessionId: string;
    route: Route;
    configId: string;
    connectionEpoch: number;
    nativeSessionId: string | null;
    /** 本回合工具实际报告/选中的模型；未报告时为 null。 */
    reportedModel?: string | null;
    /** 握手/选型回执里确认的模型；不等于本回合实际报告。 */
    selectedModel?: string | null;
    state: SessionState;
}
export interface MessageInput {
    kind: "message";
    sessionId: string;
    text: string;
}
/** 澄清答复必须携带完整 RequestRef，才能回到原调用。 */
export interface AnswerInput {
    kind: "answer";
    sessionId: string;
    text: string;
    request: RequestRef;
}
/** 原生许可决定同样绑定完整 RequestRef。 */
export interface DecisionInput {
    kind: "decision";
    sessionId: string;
    decision: "approve" | "deny";
    request: RequestRef;
    /** 供应商原选项标识，若协议要求。 */
    nativeOptionId?: string;
}
export type MemberInput = MessageInput | AnswerInput | DecisionInput;
export type DeliveryState = "queued" | "delivered" | "unknown" | "unsupported";
export interface DeliveryReceipt {
    state: DeliveryState;
    request: RequestRef | null;
    deliveryId: string | null;
    sentAt: string;
    detail?: string;
}
export interface StopReport {
    state: "stopped" | "unconfirmed" | "unsupported";
    exitCode: number | null;
    signal: string | null;
    descendantStops: Array<{
        pid: number;
        state: "stopped" | "unconfirmed";
    }>;
    evidence: string[];
    stoppedAt: string;
}
export interface AttemptResult {
    attemptId: string;
    exitCode: number | null;
    finalText: string | null;
    artifacts: ArtifactRef[];
    verification: Array<{
        command: string;
        exitCode: number;
        at: string;
    }>;
    completedAt: string;
}
export interface RuntimePort {
    probe(config: LaunchConfig): Promise<CapabilitySet>;
    start(context: StartContext): Promise<RuntimeSession>;
    send(session: RuntimeSession, input: MemberInput): Promise<DeliveryReceipt>;
    events(session: RuntimeSession): AsyncIterable<AdapterEvent>;
    cancel(session: RuntimeSession): Promise<DeliveryReceipt>;
    resume(context: StartContext, nativeRef: string): Promise<RuntimeSession>;
    stop(session: RuntimeSession): Promise<StopReport>;
    collect(session: RuntimeSession): Promise<AttemptResult>;
}
export type { FileOperations, FileStat, IpcEndpoint, ManagedProcess, ManagedProcessSpec, PlatformDirs, PlatformHost, UserIdentity, } from "./platform-host.js";
