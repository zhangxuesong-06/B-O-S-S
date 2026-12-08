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

export const CAPABILITY_NAMES = [
  "conversation.read",
  "conversation.send",
  "conversation.reply",
  "permission.native",
  "cancel",
  "resume",
  "workspace.read",
  "workspace.write",
  "artifact.report",
] as const;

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
export type AdapterEvent = Omit<PublicEvent, "seq"> & { seq?: never };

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
  client: { path: string; source: string };
  concerns: GitCompatibilityConcern[];
  /** 无需更换客户端才能继续。 */
  verified: boolean;
}


export interface BaseRef {
  files: Array<{ path: string; version: string; sha256: string }>;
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
  authorization: { kind: "user" | "policy" | "request"; ref: string };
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
  env?: Array<{ name: string; value: string }>;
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

export type SessionState =
  | "starting"
  | "running"
  | "waiting"
  | "closed"
  | "unknown";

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
  descendantStops: Array<{ pid: number; state: "stopped" | "unconfirmed" }>;
  evidence: string[];
  stoppedAt: string;
}

export interface AttemptResult {
  attemptId: string;
  exitCode: number | null;
  finalText: string | null;
  artifacts: ArtifactRef[];
  verification: Array<{ command: string; exitCode: number; at: string }>;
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

/**
 * 前后端公共数据（前后端架构 §4）。
 *
 * 后端是运行状态的唯一写入方。下面这些类型是前端能看到的全部：它凭
 * `BackendSnapshot` 渲染当前状态、按序消费 `BackendEvent`、用
 * `BackendCommand` 提交用户动作。任何前端（终端界面、桌面、Web）都只
 * 经此与后端往来，不读数据库、不持有进程句柄。
 */

/** 前后端契约版本；含义发生不兼容变化时递增。 */
export const BACKEND_CONTRACT_VERSION = 1;

/**
 * 窗格内容的来源（§2.3、§7）。三种来源共用同一个窗格模型，但控制能力
 * 不同：结构化窗格可以收发消息与原生许可；结果型窗格只在命令结束时给出
 * 结果；终端窗格显示屏幕缓冲，输入必须经用户显式接管。
 */
export type PaneSource = "structured" | "result-only" | "terminal";

/** 事件的来源：三种窗格来源，加上后端自身的状态变化。 */
export type EventSource = PaneSource | "backend";

/**
 * 后端在某个窗格上允许的动作。未列出的动作前端不得发出命令，后端也会
 * 拒绝。它由后端根据来源、接入状态与输入开关算出，前端不自行推断。
 */
export type FrontendCapability =
  | "observe"
  | "send"
  | "answer"
  | "approve"
  | "deny"
  | "stop"
  | "revoke"
  | "takeover";

/** 前端可以向后端提交的命令名；与设计文档 §4.3 一一对应。 */
export const BACKEND_COMMAND_NAMES = [
  "project.open",
  "agent.refresh",
  "agent.select",
  "task.create",
  "task.update",
  "task.confirm",
  "run.start",
  "run.pause",
  "run.resume",
  "run.cancel",
  "run.retry",
  "request.answer",
  "request.approve",
  "request.deny",
  "member.send",
  "member.input.enable",
  "member.revoke",
  "terminal.attach",
  "terminal.detach",
  "terminal.takeover",
  "terminal.input",
  "terminal.resize",
  "artifact.preview",
  "verification.run",
  "delivery.approve",
  "delivery.reject",
] as const;

export type BackendCommandName = (typeof BACKEND_COMMAND_NAMES)[number];

/** 终端会话的接入状态（§2.3、§7）。 */
export type TerminalAttachState =
  /** 只读观察，不发送任何输入。 */
  | "observe"
  /** 用户持有该会话的接管租约，可以向它发送输入。 */
  | "takeover"
  /** 终端提示无法可靠解析：只能由用户人工接管，后端不合成请求引用。 */
  | "manual-takeover";

/**
 * 终端接管租约。只有持有者可以向 `sessionId` 这个终端会话写入输入；
 * 另一个会话的租约不能授权本会话。
 */
export interface TakeoverLease {
  sessionId: string;
  /** 持有租约的前端客户端身份，与命令的 `client` 一致。 */
  owner: string;
  acquiredAt: string;
  /** 已释放的租约不再授权任何输入。 */
  releasedAt: string | null;
}

/**
 * 一次受管终端会话（§4.1、§7）。只含标识、尺寸与接管状态：屏幕缓冲
 * 按需读取，不放进快照。
 */
export interface TerminalSession {
  sessionId: string;
  route: Route;
  configId: string;
  /** 屏幕宽高，以字符为单位。 */
  columns: number;
  rows: number;
  attachState: TerminalAttachState;
  /** 当前持有接管租约的客户端；没有租约时为 null。 */
  leasedBy: string | null;
}

/** 窗格里的一条可见记录。 */
export interface PaneEntry {
  id: string;
  /** denial：宿主按范围拒绝，不是成员失败，界面要能区分。 */
  kind: "message" | "tool" | "result" | "summary" | "heartbeat" | "denial";
  text: string;
  time: string;
  source: string;
  progress: boolean;
}

/** 待用户处理的澄清或许可；完整引用供后端重新核对。 */
export interface PendingRequest {
  request: RequestRef;
  /** 拥有该请求的窗格。 */
  paneId: string;
  title: string;
  command: string | null;
  scope: string | null;
}

export type PaneStatus =
  | "running"
  | "waiting"
  | "awaiting_user"
  | "awaiting_permission"
  | "done"
  | "failed"
  | "blocked";

/**
 * 窗格快照。只含后端拥有的状态；滚动、搜索、展开与焦点属于前端本地
 * ViewState，不在这里往返。
 *
 * 每个窗格都带 `source`，以及完整的 runId / nodeId / attemptId / agentId：
 * 结构化事件窗格与原生终端窗格显示同一组标识。
 */
export interface PaneSnapshot {
  id: string;
  source: PaneSource;
  route: Route;
  /** 冗余给出，前端不必从 route 里取。 */
  runId: string;
  nodeId: string;
  attemptId: string;
  sessionId: string;
  /** 产生该窗格内容的启动配置。 */
  agentId: string;
  role: string;
  status: PaneStatus;
  entries: PaneEntry[];
  pendingRequests: PendingRequest[];
  /** 后端是否接受向该窗格发送普通消息。 */
  inputEnabled: boolean;
  /** 后端在该窗格上允许的动作。 */
  capabilities: FrontendCapability[];
  /** 仅终端窗格携带；其他来源为 null。 */
  terminal: TerminalPaneState | null;
  /** 结果型窗格的最终文本；运行中为 null。 */
  resultText: string | null;
}

/** 终端窗格的接入与归属状态。 */
export interface TerminalPaneState {
  attachState: TerminalAttachState;
  /** 当前持有接管租约的客户端；没有租约时为 null。 */
  leasedBy: string | null;
}

/** 一个节点尝试在快照中的状态。 */
export interface NodeSnapshot {
  nodeId: string;
  attemptId: string;
  revision: number;
  status: "pending" | "running" | "done" | "failed" | "paused" | "blocked";
  /** 该节点当前尝试的窗格。 */
  paneIds: string[];
  artifactIds: string[];
}

/** 一次运行在快照中的状态。 */
export interface RunSnapshot {
  runId: string;
  graphId: string;
  graphRevision: number;
  /** 运行当前的图修订号。 */
  revision: number;
  status: "starting" | "running" | "paused" | "completed" | "failed" | "blocked";
  panes: PaneSnapshot[];
  nodes: NodeSnapshot[];
  artifacts: ArtifactRef[];
}

/** 任务图在快照中的摘要；完整图仍由 planning 模块拥有。 */
export interface TaskGraphSummary {
  graphId: string;
  revision: number;
  state: "draft" | "confirmed";
  hash: string | null;
  objective: string;
  nodeIds: string[];
}

/**
 * 快照中的会话条目。结构化、结果型与终端会话共用同一列表，靠 `source`
 * 区分；终端会话另有 `TerminalSession` 条目。
 */
export interface SessionSnapshot {
  sessionId: string;
  route: Route;
  configId: string;
  agentId: string;
  role: string;
  source: PaneSource;
  connectionEpoch: number;
  state: SessionState;
  inputEnabled: boolean;
}

/** 交付预览在快照中的摘要。 */
export interface DeliverySnapshot {
  status: "pending" | "applied" | "denied" | "conflict" | "blocked";
  pending: number;
  deletions: number;
  detail?: string;
  /** 待写回的文件；path 相对用户工作区根。 */
  items: Array<{ path: string; mode: "create" | "replace"; status: "ready" | "conflict" }>;
}

/** 审计摘要：供前端显示，详细记录仍在审计文件里。 */
export interface AuditSummary {
  denials: number;
  decisions: number;
  stops: number;
}

/** 命令回执状态：已受理 → 已完成 | 已拒绝 | 执行失败。 */
export type CommandReceiptStatus =
  | "accepted"
  | "completed"
  | "rejected"
  | "failed";

/**
 * 一条命令的回执。同一 `commandId` 重放时返回同一张回执；`code` 是拒绝
 * 时的稳定错误码（与 `ContractError.code` 同一套）。
 */
export interface CommandReceipt {
  commandId: string;
  acceptedAt: string;
  /** 尚未结束时为 null。 */
  completedAt: string | null;
  status: CommandReceiptStatus;
  /** 供人阅读的说明；拒绝时给出原因。 */
  detail: string | null;
  /** 拒绝或失败时的稳定错误码。 */
  code: string | null;
}

/**
 * 后端推送给前端的一份完整状态。前端只凭它就能渲染，不需要读 SQLite
 * 或持有进程句柄。
 */
export interface BackendSnapshot {
  contractVersion: number;
  projectId: string;
  /** 单调递增；命令用 expectedRevision 与它比对，不一致即拒绝。 */
  revision: number;
  /** 快照已包含的最后事件序号；订阅从 afterSeq = lastSeq 开始。 */
  lastSeq: number;
  generatedAt: string;
  /** 已确认的任务图；尚未确认时为 null。 */
  graph: TaskGraphSummary | null;
  runs: RunSnapshot[];
  sessions: SessionSnapshot[];
  terminals: TerminalSession[];
  /** 全部待处理请求，供管理区统一显示，独立于窗格来源。 */
  pendingRequests: PendingRequest[];
  delivery: DeliverySnapshot | null;
  audit: AuditSummary;
  /** 命令回执，供客户端核对自己提交的命令。 */
  receipts: CommandReceipt[];
  /** 当前生效的终端接管租约。 */
  leases: TakeoverLease[];
}

/**
 * 前端提交给后端的命令信封。
 *
 * 带副作用的命令在 payload 里携带完整路由与 RequestRef，并显式给出
 * connectionEpoch；后端逐项比对，任何一项不符都在到达 Agent 之前拒绝。
 * `payload` 的形状由 `type` 决定，运行时由 `src/backend/contracts.ts`
 * 逐类校验。
 */
export interface BackendCommand {
  /** 客户端生成，用于去重；同一 ID 重放不产生第二次副作用。 */
  commandId: string;
  type: BackendCommandName;
  projectId: string;
  /** 客户端看到快照时的 revision；省略表示不检查版本。 */
  expectedRevision?: number;
  /** 提交命令的客户端身份；终端输入必须与接管租约的持有者一致。 */
  client?: string;
  payload: Record<string, unknown>;
}

/**
 * 后端向前端推送的有序事件。在 PublicEvent 之上补充来源：前端据此把
 * 事件放进正确的窗格，并区分窗格内容与后端自身的状态变化。
 */
export interface BackendEvent extends PublicEvent {
  /** 事件内容来自哪一类窗格来源；后端状态变化为 "backend"。 */
  source: EventSource;
}

export type {
  FileOperations,
  FileStat,
  IpcEndpoint,
  ManagedProcess,
  ManagedProcessSpec,
  PlatformDirs,
  PlatformHost,
  UserIdentity,
} from "./platform-host.js";
