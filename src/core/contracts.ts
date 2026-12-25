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
  /**
   * 允许在写范围内申请逐次审批的文件操作（例如原生 ACP 编辑许可）。
   *
   * 与 `approvalOperations` 分开：后者限定"哪些命令可以逐次申请"，这项
   * 限定"范围内的文件修改可以逐次申请"。`single-edit` 的文件编辑许可是
   * 这类，它的命令审批列表保持为空。
   */
  allowFileApproval: boolean;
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
  /**
   * 同一真实会话的原生 TUI 启动参数（P0 路线 A）。
   *
   * 仅内存交给受管终端宿主启动观察窗格；env 含临时服务凭据，绝不写进
   * 快照或持久化的 terminals.json。
   */
  nativeAttach?: {
    executable: string;
    argv: string[];
    cwd: string;
    env?: Record<string, string>;
    product?: string;
  };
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
 * 后端是运行状态的唯一写入方。前端只凭 `BackendSnapshot` 渲染当前状态、
 * 按序消费 `BackendEvent`、用 `BackendCommand` 提交用户动作。任何前端
 * （终端界面、桌面、Web）都只经此与后端往来：不读数据库、不持有进程
 * 句柄，也不根据窗格文字推断许可结果。
 *
 * 快照按**选中的那一次运行**组织：顶层给出项目、Agent、任务图、这一次
 * 运行（`run`）、它的节点、窗格、请求与产物；另有 `runs` 列出全部运行，
 * 供客户端切换。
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
 * 窗格的接入状态。只有终端窗格会用到 observing / taken-over；结构化与
 * 结果型窗格恒为 detached（它们没有可接管的终端）。
 */
export type PaneAttach = "detached" | "observing" | "taken-over";

/**
 * 界面知道、可以在一个窗格上发出的动作。某个窗格**此刻**提供其中哪些，
 * 由后端按真实依据算出（见 `src/backend/contracts.ts` 的 `capabilitiesFor`）
 * 并随窗格下发；前端只显示，不自行推断，未列出的动作不产生命令。
 */
export type FrontendCapability =
  | "observe"
  | "approve"
  | "answer"
  | "stop"
  | "revoke"
  | "retry"
  | "send"
  | "takeover";

/** 与前端约定一致的取值集合，供校验器使用。 */
export const FRONTEND_CAPABILITIES = [
  "observe",
  "approve",
  "answer",
  "stop",
  "revoke",
  "retry",
  "send",
  "takeover",
] as const;

/**
 * 前端可以向后端提交的命令名。设计文档 §4.3 的 26 个命令全部保留；另有
 * 当前客户端已经在发送、后端必须能识别的 9 个：agent.add、agent.models、
 * attempt.stop、attempt.retry、preferences.export、preferences.import、
 * release.audit、terminal.release、workspace.init。
 */
export const BACKEND_COMMAND_NAMES = [
  "project.open",
  "project.configure",
  "agent.refresh",
  "agent.select",
  "agent.add",
  "agent.models",
  "task.create",
  "task.update",
  "task.confirm",
  "run.start",
  "run.pause",
  "run.resume",
  "run.cancel",
  "run.retry",
  "attempt.stop",
  "attempt.retry",
  "request.answer",
  "request.approve",
  "request.deny",
  "member.send",
  "member.input.enable",
  "member.revoke",
  "terminal.attach",
  "terminal.detach",
  "terminal.takeover",
  "terminal.release",
  "terminal.input",
  "terminal.resize",
  "artifact.preview",
  "verification.run",
  "delivery.approve",
  "delivery.reject",
  "preferences.export",
  "preferences.import",
  "release.audit",
  "workspace.init",
] as const;

export type BackendCommandName = (typeof BACKEND_COMMAND_NAMES)[number];

/* ------------------------------------------------------------------ */
/* 项目、Agent 与任务图                                                  */
/* ------------------------------------------------------------------ */

/**
 * 项目级设置。与 `ui/settings.ts` 的 `ProjectSettings` 逐字段一致——搬进契约
 * 是为了让客户端的设置页只读快照，不必自己读状态文件。
 */
export interface ProjectSettingsSnapshot {
  filePolicy: "auto" | "files" | "git";
  delegation: "auto" | "required" | "lead-only";
  memberInput: boolean;
  concurrency: number;
}

/** 项目在快照中的身份与位置。`root` 是表头显示的工作区根。 */
export interface ProjectSnapshot {
  projectId: string;
  /** 用户选择的工作区根目录。 */
  root: string;
  /** 后端保存该项目状态的目录；前端只用于显示。 */
  dataDir: string;
  /** 当前生效的项目设置。 */
  settings: ProjectSettingsSnapshot;
}

/** 配置向导提交的候选与模型选择（B3）。 */
export interface AgentChoice {
  candidateId: string;
  model: string | null;
}

/** 用户为本项目选定的一个 Agent 及它实际使用的模型。 */
export interface AgentRef {
  agentId: string;
  product: string;
  version: string | null;
  /** 选中的模型；未指定时为 null，沿用工具默认。 */
  model: string | null;
  executable: string;
  /**
   * 启动参数（不含可执行文件本身）。
   *
   * 界面用它显示"将要运行的完整命令"——只给可执行文件路径，用户看不出
   * 这个入口是以什么模式启动的（`--profile acp` 与 `--profile headless`
   * 是两种完全不同的运行模式）。
   */
  argv: string[];
}

/** 任务图里的一个节点：足以在关系图上画出一个方框。 */
export interface GraphNodeSnapshot {
  nodeId: string;
  title: string;
  role: string;
  /** 可读取的工作区相对范围。 */
  readScopes: string[];
  /** 可写入的工作区相对范围；只读节点为空。 */
  writeScopes: string[];
  /** 以下为 B6 供确认页展示的节点详情（旧快照可缺省）。 */
  inputs?: string[];
  outputs?: string[];
  acceptance?: string[];
  approvalOperations?: string[];
  allowFileApproval?: boolean;
  permissionProfile?: string;
  workspacePolicy?: string;
  tempDir?: string;
  owner?: string | null;
  /** 建议的执行配置（只含公开标识，不含凭据/环境）。 */
  suggestedConfig?: {
    configId: string;
    agentId: string;
    product: string;
    model: string | null;
  } | null;
}

export interface PlanQuestionOptionSnapshot {
  id: string;
  label: string;
  impact?: string;
}

export interface PlanQuestionSnapshot {
  id: string;
  text: string;
  /** 空数组表示开放题。 */
  options: PlanQuestionOptionSnapshot[];
  recommendedOptionId?: string | null;
  recommendationReason?: string | null;
}

export interface PlanCandidateSnapshot {
  id: string;
  label: string;
  summary?: string;
  impact?: string;
  recommended?: boolean;
  reason?: string;
}

export interface TaskGraphPreviewSnapshot {
  mode: string;
  nodeCount: number;
  reasons: string[];
  requiresConfirmation: boolean;
  /** 旧字符串澄清列表（由 questions 派生，兼容读取）。 */
  clarifications: string[];
  /** P1 动态提案问题；零问题为 []。 */
  questions?: PlanQuestionSnapshot[];
  /** P1 候选方案与推荐理由。 */
  candidates?: PlanCandidateSnapshot[];
  recommendedCandidateId?: string | null;
  recommendationReason?: string | null;
  /** 提案来源：lead/fixture/template/fallback。 */
  source?: "lead" | "fixture" | "template" | "fallback";
  leadError?: string;
  /** Lead 规划失败分类（与 leadError 配套；旧客户端忽略）。 */
  leadErrorKind?: "no_proposal" | "invalid_proposal" | "validation_failed" | "planning_failed";
}

export interface TaskGraphDelegationSnapshot {
  mode: "auto" | "required" | "lead-only";
  minimumWorkers: number;
  workerNodes: string[];
  distinctOwners: string[][];
}

/** 任务图的依赖边。depends_on：后者等待前者；provides：前者向后供给产物。 */
export interface GraphEdgeSnapshot {
  from: string;
  to: string;
  kind: "depends_on" | "provides";
}

/**
 * 图的一条校验问题或阻塞项。
 *
 * 与 `planning/graph.ts` 的 `Issue` 逐字段一致——这里不是新设计，是把已有的
 * 领域类型搬进契约，好让客户端不必再自己校验图。`nodeId` / `path` 只在问题
 * 能定位到某个节点或某个工作区路径时才出现。
 */
export interface GraphIssueSnapshot {
  code: string;
  severity: "error" | "warning";
  message: string;
  nodeId?: string;
  path?: string;
}

/**
 * 任务图在快照中的样子。只凭它就能画出关系图：节点方框、连线、工作区根。
 * 完整图（指令、验收条件等）仍由 planning 模块拥有。
 */
export interface TaskGraphSnapshot {
  graphId: string;
  revision: number;
  objective: string;
  state: "draft" | "confirmed";
  /** 确认时冻结的内容哈希；草稿为 null。 */
  hash: string | null;
  workspace: { root: string; mode: "git" | "files" | "plain" };
  nodes: GraphNodeSnapshot[];
  edges: GraphEdgeSnapshot[];
  /**
   * 草稿阶段就已确定、确认时必须处理的阻塞项；没有时为空数组。
   *
   * 为空不代表图没问题——校验问题看 `issues`。两者的区别是：`blockers` 是
   * 生成草稿时就知道要用户拍板的事，`issues` 是后端对整张图的校验结果。
   */
  blockers: GraphIssueSnapshot[];
  /** 后端对当前图的校验结果；没有问题时为空数组。 */
  issues: GraphIssueSnapshot[];
  /** 以下为 B6 供确认页展示的规划解释与约束（旧快照可缺省）。 */
  preview?: TaskGraphPreviewSnapshot;
  delegation?: TaskGraphDelegationSnapshot;
  finalAcceptance?: { mode: "user" | "auto"; requiredEvidence: string[] };
  requiresIndependentReview?: boolean;
}

/** 全部运行列表里的一项，供客户端切换运行；细节在选中后由快照给出。 */
export interface RunListItem {
  runId: string;
  graphId: string;
  revision: number;
  status: RunStatus;
}

export type RunStatus =
  | "starting"
  | "running"
  /** 有请求在等用户决定；运行本身没有停下。 */
  | "awaiting_user"
  | "paused"
  | "completed"
  | "failed"
  | "blocked"
  | "cancelled";

/** 一次运行实际使用的 Agent；与用户当前选定项可能不同（运行开始后改过选择）。 */
export interface RunAgentRef {
  agentId: string;
  product: string;
  model: string | null;
}

/**
 * 团队运行的证据摘要。
 *
 * 只放"用户批准之后最该核对"的三项：澄清请求是否真的收到了答案、这个决定
 * 来自哪里、以及实际执行了几次许可。**完整的团队审计不进契约**——它有二十
 * 多个字段、`audit` 还是随实现变的异构结构，冻进来只会让契约跟着实现漂。
 */
export interface RunTeamEvidence {
  /** 澄清请求的原生调用最终拿到的答案；证明用户的回答真的送达了工具。 */
  askToolAnswer: string;
  /** 决定来源，例如 `cli-user`。 */
  userDecisionSource: string;
  /** 实际执行的许可次数（批准为 1，拒绝为 0）。 */
  executions: number;
}

/** 选中的那一次运行。 */
export interface RunSnapshot {
  runId: string;
  graphId: string;
  graphRevision: number;
  /** 运行当前的图修订号。 */
  revision: number;
  status: RunStatus;
  /** live=真实会话；team=多成员；synthetic=未启动真实会话。 */
  mode: "live" | "synthetic" | "team";
  createdAt: string;
  /**
   * 这次运行实际改动文件的工作区根。
   *
   * **没有证据时是 `null`，不是项目根。** 运行通常在 `<dataDir>/runs/<id>/`
   * 下的副本里跑，那个路径没有被记进运行状态；用 `viewPath` 的目录顶替会给出
   * 运行目录，用项目根顶替会给出用户原目录——两个都是错的，而界面会把它
   * 当成"文件改在这里"显示给用户。
   *
   * 按快照的不变式"不得声称没有证据的事"，宁可缺席：界面的处理是"不知道
   * 工作区"，而不是一个错的值。
   */
  workspace: string | null;
  /** 这次运行使用的成员与 Lead；未用到的为 null。 */
  member: RunAgentRef | null;
  lead: RunAgentRef | null;
  /**
   * 还有几条请求在等用户决定。
   *
   * 客户端可以自己数 `requests` 里 `pending` 的条数，但那样"运行头部显示
   * 几条待办"与"管理区列表"两处算法会分叉。这里给出权威计数。
   */
  unresolvedRequests: number;
  /** 同屏视图文件的路径；只供兼容读取，不是快照的数据来源。 */
  viewPath: string | null;
  /**
   * 团队运行的证据摘要；单会话运行与图运行为 null。
   *
   * 没有证据时给 `null` 而不是省略字段：与 `reason` / `verification` 一致，
   * 客户端读到 `null` 就知道"这次运行没有团队证据"，不必再区分"字段缺席"。
   */
  team: RunTeamEvidence | null;
  /** 宿主组合后的验收结果；尚未执行时为 null。 */
  verification: VerificationSnapshot | null;
  /**
   * 本服务实例是否持有这次运行的控制句柄，能立即执行 attempt.stop /
   * run.cancel（B5/F4）。跨进程属主或已收尾的运行为 false：界面据此提前
   * 置灰停止入口，而不是提交后才知道不可达。
   */
  ownerReachable: boolean;
  /**
   * 运行失败或阻塞的原因，原样显示给用户；正常运行时为 null。
   * 没有这个字段时，界面只能显示"失败"而说不出为什么。
   */
  reason: string | null;
}

/** 宿主验收（T24）：命令、退出码与输出，供界面如实显示。 */
export interface VerificationSnapshot {
  command: string | null;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  attempts: number;
}

/** 一次节点尝试在快照中的状态。 */
export interface NodeSnapshot {
  nodeId: string;
  title: string;
  role: string;
  status: "pending" | "running" | "done" | "failed" | "paused" | "blocked";
  /** 它等待哪些上游节点。 */
  dependsOn: string[];
  /** 该节点已有的全部尝试，按时间先后；最后一个是当前尝试。 */
  attemptIds: string[];
  artifactIds: string[];
  paneIds: string[];
  readScopes: string[];
  writeScopes: string[];
}

/**
 * 节点的授权：后端据此决定这个节点的窗格能提供哪些动作，并在命令执行时
 * 重新核对。它是 Assignment 与节点策略在快照中的投影，由后端写下。
 */
export interface NodeAuthorisation {
  nodeId: string;
  /** 该节点当前尝试使用的启动配置；能力证据按它查。 */
  configId: string;
  permissionProfile: string;
  /** 节点要求的权限档是只读：不得授予写或终端接管。 */
  readOnly: boolean;
  /** 节点策略是否允许用户向它发送普通消息。 */
  allowMemberInput: boolean;
  /** 节点策略是否允许用户回答澄清。 */
  allowAnswer: boolean;
  /** 允许在写范围内申请逐次审批的文件操作（与命令清单分开）。 */
  allowFileApproval: boolean;
  /** 范围内仍需逐次审批的命令；为空表示这个节点没有需要决定的许可。 */
  approvalOperations: string[];
}

/* ------------------------------------------------------------------ */
/* 终端会话与接管                                                       */
/* ------------------------------------------------------------------ */

/** 终端会话的接入状态（§2.3、§7）。 */
export type TerminalAttachState =
  /** 只读观察，不发送任何输入。 */
  | "observe"
  /** 用户持有该会话的接管租约，可以向它发送输入。 */
  | "takeover"
  /** 终端提示无法可靠解析：只能由用户人工接管，后端不合成请求引用。 */
  | "manual-takeover";

/**
 * 终端接管租约。只有持有者可以向 `sessionId` 这个终端会话写入**输入**；
 * 另一个会话的租约不能授权本会话。观察与调整尺寸不需要租约。
 */
export interface TakeoverLease {
  sessionId: string;
  /** 持有租约的前端客户端身份，与命令的 `operator` 一致。 */
  owner: string;
  acquiredAt: string;
  /** 已释放的租约不再授权任何输入。 */
  releasedAt: string | null;
}

/**
 * 一次受管终端会话（§4.1、§7）。只含标识、尺寸与接管状态：屏幕缓冲
 * 按需读取，由窗格的 `screen` 单独下发。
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

/** 终端屏幕缓冲：只存宿主给出的单元，不做任何结构化推断。 */
export interface ScreenCursor {
  /** 0 起始的行/列。 */
  row: number;
  col: number;
  visible: boolean;
}

export interface ScreenCell {
  /** 该格的字符；宽字符第二格为空串（由 width=2 的格占用）。 */
  text: string;
  /** 宽字符=2；普通格省略。 */
  width?: 2;
  /** CSS 颜色（#rrggbb）；缺省为终端默认色。 */
  fg?: string | null;
  bg?: string | null;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strike?: boolean;
}

export interface ScreenBuffer {
  columns: number;
  rows: number;
  lines: string[];
  /** 是否处于备用屏幕（全屏 TUI）。 */
  alternateScreen: boolean;
  /** 可选增量字段（P0 屏幕格式，2026-12-25 前端确认）。 */
  cursor?: ScreenCursor;
  /**
   * 仅当存在颜色/样式/宽字符时出现：每行一个数组、行内按列下标索引。
   * 行数不保证等于 rows，行内长度可短于 columns（尾部省略表示默认空白格）；
   * 宽字符 `width: 2` 后紧跟一个 `text: ""` 占位格，行内下标等于视觉列。
   */
  cells?: ScreenCell[][];
  /** 主屏滚出顶部的历史纯文本行（旧客户端忽略；最多 1000 行，旧→新）。 */
  scrollback?: string[];
}

/* ------------------------------------------------------------------ */
/* 窗格与请求                                                           */
/* ------------------------------------------------------------------ */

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

export type PaneStatus =
  | "running"
  | "waiting"
  | "awaiting_user"
  | "awaiting_permission"
  | "done"
  /** 尝试失败：界面必须能与成功区分，不得折叠成 done。 */
  | "failed"
  /** 尝试被宿主或权限边界挡住：不是成员失败，但也没有完成。 */
  | "blocked";

/** 窗格里内嵌的一条待处理请求；与顶层 `requests` 是同一个请求。 */
export interface PendingApproval {
  ref: RequestRef;
  title: string;
  command?: string | null;
  scope?: string | null;
}

/** 管理区里的一条待处理请求。 */
export interface RequestSnapshot {
  request: RequestRef;
  /** 拥有该请求的窗格；Lead 转发或仅结果运行里的请求不属于任何窗格，为 null。 */
  paneId: string | null;
  kind: RequestKind;
  text: string;
  command: string | null;
  scope: string | null;
  status: "pending" | "decided" | "expired";
}

/**
 * 窗格快照。只含后端拥有的状态；滚动、搜索、展开与焦点属于前端本地
 * ViewState，不在这里往返。
 *
 * 两个容易混淆的事实是分开的：
 * - `capabilities` 含 `"send"`：这个窗格**允许开启输入**；
 * - `inputEnabled`：输入**现在已开启**，此刻可以发消息。
 */
export interface PaneSnapshot {
  paneId: string;
  runId: string;
  nodeId: string;
  attemptId: string;
  sessionId: string;
  /** 产生该窗格内容的启动配置；窗格标题栏显示它的产品名。 */
  agentId: string;
  role: string;
  product: string;
  source: PaneSource;
  status: PaneStatus;
  attach: PaneAttach;
  /** 后端此刻在该窗格上允许的动作；前端只显示，不推断。 */
  capabilities: FrontendCapability[];
  /** 输入现在是否已开启。 */
  inputEnabled: boolean;
  entries: PaneEntry[];
  pendingApprovals: PendingApproval[];
  lastProgressAt: string | null;
  /** 终端窗格当前显示的屏幕；其他来源或尚未读取时为 null。 */
  screen: ScreenBuffer | null;
  /** 无法解析的终端提示：只显示人工接管状态，后端不合成 RequestRef。 */
  manualTakeover: boolean;
  /** 当前持有接管租约的客户端；没有租约时为 null。 */
  operator: string | null;
}

/** 快照中的会话条目。三种来源共用同一列表，靠 `source` 区分。 */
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

/** 产物在快照中的摘要。 */
export interface ArtifactSnapshot {
  artifactId: string;
  nodeId: string;
  attemptId: string;
  /** 相对工作区根的路径。 */
  path: string;
  sha256: string;
  verified: boolean;
}

/** 交付预览在快照中的摘要。 */
export interface DeliverySnapshot {
  status: "pending" | "applied" | "denied" | "conflict" | "blocked";
  pending: number;
  deletions: number;
  detail?: string;
  /** 待写回的文件；path 相对用户工作区根。 */
  items: Array<{
    path: string;
    mode: "create" | "replace";
    status: "ready" | "conflict";
  }>;
}

/** 审计摘要：供前端显示，详细记录仍在审计文件里。 */
export interface AuditSummary {
  denials: number;
  decisions: number;
  /**
   * 已记录的停止次数。`null` 表示后端**没有记录**过停止次数，前端不得
   * 显示成 0——把“没记过”和“一次都没停”混为一谈会给出错误的证据。
   */
  stops: number | null;
}

/** 命令回执状态：已受理 → 已完成 | 已拒绝 | 执行失败。 */
export type CommandReceiptStatus =
  | "accepted"
  | "completed"
  | "rejected"
  | "failed";

/**
 * 一条命令的回执。同一 `commandId` 重放时返回同一张回执；`code` 是拒绝
 * 或失败时的稳定错误码。回执必须回指原命令的 `commandId`。
 */
export interface CommandReceipt {
  commandId: string;
  /** 回执对应的命令名，供客户端核对。 */
  type: BackendCommandName;
  acceptedAt: string;
  /** 尚未结束时为 null。 */
  completedAt: string | null;
  status: CommandReceiptStatus;
  /** 供人阅读的说明；拒绝时给出原因。 */
  detail: string | null;
  /** 拒绝或失败时的稳定错误码。 */
  code: string | null;
  /**
   * 完成后的结果数据（例如 `agent.refresh` 的候选列表、`run.start` 的
   * runId）。没有结果时为 null；客户端不得把它当成功标志，成功看 status。
   */
  result: Record<string, unknown> | null;
}

/**
 * 后端给前端的一份完整状态，按选中的那一次运行组织。前端只凭它就能
 * 渲染任务图、窗格与管理区，不需要读数据库或持有进程句柄。
 */
/**
 * 取快照时的查询条件。
 *
 * 客户端在运行之间切换时用它：不给条件就取最近一次运行，给了 `runId` 就
 * 只看那一次。`graphId` 用于还没开始运行时先看图。
 */
export interface SnapshotQuery {
  /** 只看某一次运行；不填时取最近一次运行。 */
  runId?: string;
  /** 只看某一张任务图；不填时取当前运行对应的图，或最近一张。 */
  graphId?: string;
}

export interface BackendSnapshot {
  contractVersion: number;
  projectId: string;
  /** 单调递增；命令用 expectedRevision 与它比对，不一致即拒绝。 */
  revision: number;
  /** 快照已包含的最后事件序号；订阅从 afterSeq = lastSeq 开始。 */
  lastSeq: number;
  generatedAt: string;
  project: ProjectSnapshot;
  /** 用户选定的成员与 Lead；未选时为 null。 */
  agents: { member: AgentRef | null; lead: AgentRef | null };
  /** 本项目引用到的启动配置及其能力证据；窗格能力按它计算。 */
  configs: CapabilitySet[];
  /** 当前任务图；尚未生成时为 null。 */
  graph: TaskGraphSnapshot | null;
  /** 选中的那一次运行；还没有运行时为 null。 */
  run: RunSnapshot | null;
  /** 全部运行，供客户端切换。 */
  runs: RunListItem[];
  /** 选中运行的节点状态。没有运行时为空。 */
  nodes: NodeSnapshot[];
  /** 选中运行里每个节点的授权。 */
  authorisations: NodeAuthorisation[];
  panes: PaneSnapshot[];
  sessions: SessionSnapshot[];
  terminals: TerminalSession[];
  /** 管理区：选中运行的待处理请求。 */
  requests: RequestSnapshot[];
  artifacts: ArtifactSnapshot[];
  delivery: DeliverySnapshot | null;
  audit: AuditSummary;
  /** 命令回执，供客户端核对自己提交的命令。 */
  receipts: CommandReceipt[];
  /** 当前生效的终端接管租约。 */
  leases: TakeoverLease[];
}

/* ------------------------------------------------------------------ */
/* 命令                                                                 */
/* ------------------------------------------------------------------ */

/**
 * 面向一次尝试的命令共用的定位：运行、节点、尝试与窗格四者必须自洽，
 * 后端逐项核对它们指向同一个窗格。
 */
export interface AttemptTarget {
  runId: string;
  nodeId: string;
  attemptId: string;
  paneId: string;
}

/** 每种命令的 payload。校验后的 payload 只保留这里列出的字段。 */
export interface BackendPayloads {
  "project.open": { root: string };
  /**
   * 一次保存成员与（可选）只读 Lead 的配置（B3）。根由服务构造参数绑定。
   * `lead` 省略沿用目标项目原值，`null` 解除绑定，对象重新选择。
   */
  "project.configure": {
    member: AgentChoice;
    lead?: AgentChoice | null;
  };
  "agent.refresh": Record<string, never>;
  "agent.select": { candidateId: string; model: string | null; role: "member" | "lead" };
  "agent.add": { executable: string; product: string | null; model: string | null; role: "member" | "lead" };
  "agent.models": { candidateId: string };
  "task.create": {
    template: "single-edit" | "literature" | "change-and-verify" | "auto";
    goal: string;
    delegation?: "auto" | "required" | "lead-only";
    businessGoal?: string;
  };
  "task.update": {
    graphId: string;
    revision: number;
    goal?: string;
    delegation?: "auto" | "required" | "lead-only";
    changes?: Array<{
      nodeId: string;
      readScopes?: string[];
      writeScopes?: string[];
      acceptance?: string[];
    }>;
    /** P1：回答绑定当前草稿版本仍待决的问题。 */
    answers?: Array<{
      questionId: string;
      optionId?: string | null;
      text?: string | null;
    }>;
  };
  "task.confirm": { graphId: string; revision: number };
  "run.start": { graphId: string; baseFrom: string | null; awaitDecisions?: boolean };
  "run.pause": { runId: string };
  "run.resume": { runId: string };
  "run.cancel": { runId: string };
  "run.retry": { runId: string };
  /**
   * 停止一个正在跑的尝试。**不需要窗格**：`runId` + `nodeId` + `attemptId`
   * 已经唯一定位它，窗格只是显示载体。
   *
   * 要求 `paneId` 会让客户端在"运行中但视图还没写"的时刻无处可取——那时
   * 快照里没有窗格，而待决请求的引用也不带窗格编号。客户端只能编一个，
   * 而编出来的编号与真实窗格不符（脚本化运行的窗格是 `pane_A`/`pane_B`，
   * 节点编号是 `spec`/`cases`）。
   *
   * 给了 `paneId` 时仍然核对它与尝试是否一致——用它做交叉验证，不是必须。
   */
  "attempt.stop": { runId: string; nodeId: string; attemptId: string; paneId?: string };
  /** 重试要按窗格的 `retry` 能力把关，所以仍需要窗格。 */
  "attempt.retry": AttemptTarget;
  /**
   * 决定必须携带完整 RequestRef，原样、不改动：答案要回到原调用，靠的就
   * 是同一个引用。引用里的 `connectionEpoch` 是请求产生时所依据的连接
   * 代次，后端要求它等于该会话**当前**的代次——重连之后的旧请求不得复活。
   */
  "request.answer": { runId: string; request: RequestRef; text: string };
  "request.approve": { runId: string; request: RequestRef };
  "request.deny": { runId: string; request: RequestRef };
  "member.send": AttemptTarget & { text: string };
  "member.input.enable": AttemptTarget & { enabled: boolean };
  "member.revoke": AttemptTarget;
  "terminal.attach": { runId: string; paneId: string };
  "terminal.detach": { runId: string; paneId: string };
  "terminal.takeover": { runId: string; paneId: string; operator: string };
  /** 释放本客户端的接管租约。 */
  "terminal.release": { runId: string; paneId: string; operator: string };
  "terminal.input": { runId: string; paneId: string; operator: string; data: string };
  /** 观察者也可以调整尺寸；不需要持有租约。 */
  "terminal.resize": { runId: string; paneId: string; columns: number; rows: number };
  "artifact.preview": { runId: string; artifactId: string };
  "verification.run": { runId: string };
  /**
   * `selectedPaths` 省略表示“交付全部就绪文件”；给出空数组表示“不交付
   * 任何文件”。两者是不同的意图，不得相互折叠。
   */
  "delivery.approve": { runId: string; selectedPaths?: string[] };
  "delivery.reject": { runId: string };
  "preferences.export": { out: string };
  "preferences.import": { file: string };
  "release.audit": { acceptance: string; zip: string | null; out: string | null };
  "workspace.init": { root: string; branch: string; include: string[]; approve: boolean };
}

/**
 * 传输边界上的命令信封。前端内部按命令类型用扁平对象，发送前封装成这个
 * 信封：`payload` 放该命令自己的全部字段（见 `BackendPayloads`）。
 *
 * `commandId` 必填：客户端在传输前生成，同一 ID 重放不产生第二次副作用。
 * `projectId` 由传输边界取自当前快照。
 */
export interface BackendCommandEnvelope {
  /** 客户端生成，用于去重；同一 ID 重放不产生第二次副作用。 */
  commandId: string;
  type: BackendCommandName;
  /**
   * 命令所属的项目。
   *
   * **引导命令（`project.open` / `agent.refresh`）在项目尚未绑定时省略。**
   * 其余命令必填；空字符串在任何情况下都非法——"没有项目"与"项目编号是空
   * 串"是两件事，后者说明生产者漏了值。
   *
   * 这个字段可选不是为了宽松：客户端连上来时还不知道项目编号，而它要发的
   * 第一条命令就是 `project.open`。把它写成必填，客户端只能伪造一个编号。
   */
  projectId?: string;
  /** 客户端看到快照时的 revision；省略表示不检查版本。 */
  expectedRevision?: number;
  /** 提交命令的客户端身份。 */
  client?: string;
  /** 该命令自己的字段，形状由 `type` 决定。 */
  payload: Record<string, unknown>;
}

/** 某一种命令：信封加上该命令确定后的 payload 形状。 */
export type BackendCommandOf<K extends BackendCommandName> = BackendCommandEnvelope & {
  type: K;
  payload: BackendPayloads[K];
};

/** 到达后端、尚未校验的命令。运行时会按 `type` 收紧 payload。 */
export type BackendCommand = BackendCommandEnvelope;

/**
 * 后端可以发出的事件种类。
 *
 * 两侧必须用同一份清单：前端遇到不认识的 kind 会静默丢弃（它的
 * `isKnownEventKind` 就是这么判的），后端多发一个名字就等于那条事件没发生。
 * 所以这张表是契约的一部分，不是实现细节。
 *
 * `run.*` / `node.status` / `snapshot.invalidated` / `task.confirmed` 属于整个
 * 运行或项目，前端不把它们归到任何一个窗格；其余事件必须带 `payload.paneId`。
 */
export const BACKEND_EVENT_KINDS = [
  "run.started",
  "snapshot.invalidated",
  "run.status",
  "run.finished",
  "node.status",
  "pane.joined",
  "pane.entry",
  "pane.status",
  "pane.heartbeat",
  "pane.attach",
  "pane.screen",
  "pane.input",
  "request.created",
  "request.decided",
  "request.expired",
  "request.closed",
  "scope.denied",
  "terminal.takeover",
  "terminal.released",
  "terminal.detached",
] as const;

export type BackendEventKind = (typeof BACKEND_EVENT_KINDS)[number];

/**
 * 后端向前端推送的有序事件。在 PublicEvent 之上补充来源与窗格归属：前端
 * 据此把事件放进正确的窗格，并区分窗格内容与后端自身的状态变化。
 *
 * ## 读这些事件时必须知道的三件事
 *
 * 1. **请求事件（`request.*` / `permission.*`）的原调用引用在
 *    `payload.requestRef`**，只在这个字段里。后端不发出带 `payload.request`
 *    的事件；读 `payload.request` 的归并逻辑会静默丢掉每一条成员请求。
 * 2. **窗格事件带 `payload.paneId`**（run.* / node.status 等运行级事件除外）：
 *    前端按它把事件放进对应的窗格。运行、节点与尝试的身份在
 *    `channel.route` 里（runId / nodeId / attemptId / sessionId）。
 * 3. **终端来源的事件永远不带请求引用**：无法解析的终端提示只体现为窗格上的
 *    `manualTakeover`，不会变成一条结构化请求。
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
